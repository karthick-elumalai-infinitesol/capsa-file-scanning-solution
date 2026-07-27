output "dashboard_url" {
  value       = aws_apigatewayv2_api.dashboard.api_endpoint
  description = "Public HTTPS URL for the CAPSA dashboard"
}

output "dashboard_function_name" {
  value       = aws_lambda_function.dashboard.function_name
  description = "Name of the dashboard Lambda function"
}
