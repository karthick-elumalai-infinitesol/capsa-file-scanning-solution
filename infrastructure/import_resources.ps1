# ============================================================================
# CAPSA Terraform Import Script
# Imports existing AWS resources into Terraform state
# Run from the infrastructure/ directory
# ============================================================================

Write-Host "=== CAPSA Terraform Import Script ===" -ForegroundColor Cyan
Write-Host "Importing existing AWS resources into Terraform state..." -ForegroundColor Cyan
Write-Host ""

# Change to infrastructure directory
Set-Location $PSScriptRoot

# ============================================================================
# 1. CloudWatch Log Groups (ECS module)
# ============================================================================
Write-Host "--- Importing CloudWatch Log Groups (ECS) ---" -ForegroundColor Yellow

terraform import module.ecs.aws_cloudwatch_log_group.clamav /ecs/capsa-prod-clamav
terraform import module.ecs.aws_cloudwatch_log_group.worker /ecs/capsa-prod-queue-worker
terraform import module.ecs.aws_cloudwatch_log_group.redis /ecs/capsa-prod-redis
terraform import module.ecs.aws_cloudwatch_log_group.sftpgo /ecs/capsa-prod-sftpgo

# ============================================================================
# 2. CloudWatch Log Groups (Lambda module)
# ============================================================================
Write-Host "--- Importing CloudWatch Log Groups (Lambda) ---" -ForegroundColor Yellow

terraform import module.lambda.aws_cloudwatch_log_group.routing_engine /aws/lambda/capsa-prod-file-routing-engine
terraform import module.lambda.aws_cloudwatch_log_group.report_generator /aws/lambda/capsa-prod-report-generator

# ============================================================================
# 3. IAM Roles
# ============================================================================
Write-Host "--- Importing IAM Roles ---" -ForegroundColor Yellow

terraform import module.iam.aws_iam_role.scan_trigger capsa-prod-lambda-scan-trigger-role
terraform import module.iam.aws_iam_role.scan_engine capsa-prod-lambda-scan-engine-role
terraform import module.iam.aws_iam_role.report_generator capsa-prod-lambda-report-generator-role
terraform import module.iam.aws_iam_role.ecs_task_execution capsa-prod-ecs-task-execution-role
terraform import module.iam.aws_iam_role.ecs_task capsa-prod-ecs-task-role
terraform import module.iam.aws_iam_role.migration_team capsa-migration-team
terraform import module.iam.aws_iam_role.sftpgo capsa-prod-sftpgo-task-role
terraform import module.iam.aws_iam_role.security_team capsa-security-team-readonly

# ============================================================================
# 4. S3 Buckets
# ============================================================================
Write-Host "--- Importing S3 Buckets ---" -ForegroundColor Yellow

terraform import module.s3.aws_s3_bucket.staging capsa-staging-203733861310
terraform import module.s3.aws_s3_bucket.clean capsa-clean-203733861310
terraform import module.s3.aws_s3_bucket.quarantine capsa-quarantine-203733861310
terraform import module.s3.aws_s3_bucket.reports capsa-reports-203733861310
terraform import module.s3.aws_s3_bucket.logging capsa-logging-203733861310
terraform import module.s3.aws_s3_bucket.cloudtrail capsa-cloudtrail-203733861310

# ============================================================================
# 5. KMS Aliases
# ============================================================================
Write-Host "--- Importing KMS Aliases ---" -ForegroundColor Yellow

terraform import module.security.aws_kms_alias.staging alias/capsa-prod-staging-key
terraform import module.security.aws_kms_alias.clean alias/capsa-prod-clean-key
terraform import module.security.aws_kms_alias.quarantine alias/capsa-prod-quarantine-key

# ============================================================================
# 6. Secrets Manager
# ============================================================================
Write-Host "--- Importing Secrets Manager Secret ---" -ForegroundColor Yellow

terraform import module.security.aws_secretsmanager_secret.sftpgo_admin arn:aws:secretsmanager:us-east-2:203733861310:secret:capsa/sftpgo-admin-password

# ============================================================================
# 7. GuardDuty Detector
# First, get the detector ID, then import
# ============================================================================
Write-Host "--- Importing GuardDuty Detector ---" -ForegroundColor Yellow

$detectorId = aws guardduty list-detectors --query "DetectorIds[0]" --output text --region us-east-2
if ($detectorId -and $detectorId -ne "None") {
    Write-Host "Found GuardDuty Detector ID: $detectorId" -ForegroundColor Green
    terraform import module.security.aws_guardduty_detector.main[0] $detectorId
} else {
    Write-Host "WARNING: Could not find GuardDuty Detector ID. You may need to run this manually." -ForegroundColor Red
}

# ============================================================================
# 8. KMS Keys (need to import the keys themselves too, since aliases reference them)
# ============================================================================
Write-Host "--- Importing KMS Keys ---" -ForegroundColor Yellow

# Get KMS key IDs by alias
$stagingKeyId = aws kms list-aliases --query "Aliases[?AliasName=='alias/capsa-prod-staging-key'].TargetKeyId | [0]" --output text --region us-east-2
$cleanKeyId = aws kms list-aliases --query "Aliases[?AliasName=='alias/capsa-prod-clean-key'].TargetKeyId | [0]" --output text --region us-east-2
$quarantineKeyId = aws kms list-aliases --query "Aliases[?AliasName=='alias/capsa-prod-quarantine-key'].TargetKeyId | [0]" --output text --region us-east-2

if ($stagingKeyId -and $stagingKeyId -ne "None") {
    Write-Host "Importing staging KMS key: $stagingKeyId" -ForegroundColor Green
    terraform import module.security.aws_kms_key.staging $stagingKeyId
}
if ($cleanKeyId -and $cleanKeyId -ne "None") {
    Write-Host "Importing clean KMS key: $cleanKeyId" -ForegroundColor Green
    terraform import module.security.aws_kms_key.clean $cleanKeyId
}
if ($quarantineKeyId -and $quarantineKeyId -ne "None") {
    Write-Host "Importing quarantine KMS key: $quarantineKeyId" -ForegroundColor Green
    terraform import module.security.aws_kms_key.quarantine $quarantineKeyId
}

Write-Host ""
Write-Host "=== Import Complete ===" -ForegroundColor Cyan
Write-Host "Run 'terraform plan' to verify the state is now in sync." -ForegroundColor Cyan