# ============================================================================
# Dashboard UI — FastAPI app deployed as Lambda behind a minimal API Gateway
# HTTP API (no load balancer). See dashboard_ui/lambda_handler.py for the
# Mangum ASGI adapter used to run the existing app.py inside Lambda.
# ============================================================================

locals {
  dashboard_ui_dir = "${path.module}/../../../dashboard_ui"
  build_dir        = "${path.module}/build"
  is_windows       = substr(path.cwd, 1, 1) == ":"

  build_command_windows = <<-EOT
    Remove-Item -Recurse -Force "${local.build_dir}" -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path "${local.build_dir}/dashboard_ui" | Out-Null
    Copy-Item "${local.dashboard_ui_dir}/app.py" "${local.build_dir}/dashboard_ui/"
    Copy-Item -Recurse -Force "${local.dashboard_ui_dir}/static" "${local.build_dir}/dashboard_ui/static"
    Copy-Item -Recurse -Force "${local.dashboard_ui_dir}/templates" "${local.build_dir}/dashboard_ui/templates"
    Copy-Item "${local.dashboard_ui_dir}/lambda_handler.py" "${local.build_dir}/"
    py -3 -m pip install --quiet --no-cache-dir --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 --only-binary=:all: -r "${local.dashboard_ui_dir}/requirements-lambda.txt" --target "${local.build_dir}"
  EOT

  build_command_unix = <<-EOT
    rm -rf "${local.build_dir}" && mkdir -p "${local.build_dir}/dashboard_ui"
    cp "${local.dashboard_ui_dir}/app.py" "${local.build_dir}/dashboard_ui/"
    cp -r "${local.dashboard_ui_dir}/static" "${local.build_dir}/dashboard_ui/static"
    cp -r "${local.dashboard_ui_dir}/templates" "${local.build_dir}/dashboard_ui/templates"
    cp "${local.dashboard_ui_dir}/lambda_handler.py" "${local.build_dir}/"
    python3 -m pip install --quiet --no-cache-dir --platform manylinux2014_x86_64 --implementation cp --python-version 3.11 --only-binary=:all: -r "${local.dashboard_ui_dir}/requirements-lambda.txt" --target "${local.build_dir}"
  EOT
}

resource "null_resource" "dashboard_build" {
  triggers = {
    requirements  = filesha1("${local.dashboard_ui_dir}/requirements-lambda.txt")
    app_code      = filesha1("${local.dashboard_ui_dir}/app.py")
    handler_code  = filesha1("${local.dashboard_ui_dir}/lambda_handler.py")
    static_hash   = sha1(join("", [for f in fileset("${local.dashboard_ui_dir}/static", "**") : filesha1("${local.dashboard_ui_dir}/static/${f}")]))
    template_hash = sha1(join("", [for f in fileset("${local.dashboard_ui_dir}/templates", "**") : filesha1("${local.dashboard_ui_dir}/templates/${f}")]))
  }

  provisioner "local-exec" {
    interpreter = local.is_windows ? ["PowerShell", "-Command"] : ["/bin/sh", "-c"]
    command     = local.is_windows ? local.build_command_windows : local.build_command_unix
  }
}

data "archive_file" "dashboard_code" {
  type        = "zip"
  source_dir  = local.build_dir
  output_path = "${path.module}/dashboard_code.zip"
  depends_on  = [null_resource.dashboard_build]
}

# ── IAM ─────────────────────────────────────────────────────────────────────

resource "aws_iam_role" "dashboard" {
  name = "capsa-${var.environment}-dashboard-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action    = "sts:AssumeRole"
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
  tags = {
    Name        = "capsa-${var.environment}-dashboard-role"
    Environment = var.environment
  }
}

resource "aws_iam_role_policy" "dashboard" {
  name   = "capsa-${var.environment}-dashboard-policy"
  role   = aws_iam_role.dashboard.id
  policy = data.aws_iam_policy_document.dashboard.json
}

data "aws_iam_policy_document" "dashboard" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["arn:aws:logs:${var.aws_region}:${var.aws_account_id}:*"]
  }

  statement {
    sid    = "S3Read"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:GetObjectTagging",
      "s3:ListBucket",
    ]
    resources = flatten([
      for arn in [var.staging_bucket_arn, var.clean_bucket_arn, var.quarantine_bucket_arn] : [arn, "${arn}/*"]
    ])
  }

  statement {
    sid    = "EC2Networking"
    effect = "Allow"
    actions = [
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DeleteNetworkInterface",
      "ec2:AssignPrivateIpAddresses",
      "ec2:UnassignPrivateIpAddresses",
    ]
    resources = ["*"]
  }
}

# ── Lambda ──────────────────────────────────────────────────────────────────

resource "aws_lambda_function" "dashboard" {
  filename         = data.archive_file.dashboard_code.output_path
  function_name    = "capsa-${var.environment}-dashboard"
  role             = aws_iam_role.dashboard.arn
  handler          = "lambda_handler.handler"
  runtime          = "python3.11"
  timeout          = 29 # API Gateway HTTP API integration timeout is a hard 29s max
  memory_size      = 512
  source_code_hash = data.archive_file.dashboard_code.output_base64sha256

  environment {
    variables = {
      AWS_ACCOUNT_ID        = var.aws_account_id
      AWS_STAGING_BUCKET    = var.staging_bucket_id
      AWS_CLEAN_BUCKET      = var.clean_bucket_id
      AWS_QUARANTINE_BUCKET = var.quarantine_bucket_id
      SFTPGO_URL            = "http://${var.sftpgo_dns_name}:8080"
      SFTPGO_ADMIN_USER     = "admin"
      SFTPGO_ADMIN_PASSWORD = var.sftpgo_admin_password
      DASHBOARD_RESULTS_DIR = "/tmp/scan_results"
      DASHBOARD_USERNAME    = var.dashboard_username
      DASHBOARD_PASSWORD    = var.dashboard_password
      SESSION_SECRET_KEY    = var.dashboard_session_secret_key
    }
  }

  vpc_config {
    subnet_ids         = var.subnet_ids
    security_group_ids = var.security_group_ids
  }

  tags = {
    Name        = "capsa-${var.environment}-dashboard"
    Environment = var.environment
  }
}

# ── API Gateway (HTTP API — minimal, no load balancer) ───────────────────────

resource "aws_apigatewayv2_api" "dashboard" {
  name          = "capsa-${var.environment}-dashboard"
  protocol_type = "HTTP"

  tags = {
    Name        = "capsa-${var.environment}-dashboard"
    Environment = var.environment
  }
}

resource "aws_apigatewayv2_integration" "dashboard" {
  api_id                 = aws_apigatewayv2_api.dashboard.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.dashboard.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "dashboard_root" {
  api_id    = aws_apigatewayv2_api.dashboard.id
  route_key = "ANY /"
  target    = "integrations/${aws_apigatewayv2_integration.dashboard.id}"
}

resource "aws_apigatewayv2_route" "dashboard_proxy" {
  api_id    = aws_apigatewayv2_api.dashboard.id
  route_key = "ANY /{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.dashboard.id}"
}

resource "aws_apigatewayv2_stage" "dashboard" {
  api_id      = aws_apigatewayv2_api.dashboard.id
  name        = "$default"
  auto_deploy = true
}

resource "aws_lambda_permission" "dashboard_apigw" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.dashboard.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.dashboard.execution_arn}/*/*"
}
