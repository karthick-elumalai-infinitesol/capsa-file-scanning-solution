# CAPSA — OpenSecOps Analyzer
# Copy infrastructure/terraform.tfvars.example to terraform.tfvars for actual values

aws_region  = "us-east-2"
environment = "prod"

# Jira Cloud Configuration
jira_url         = "https://placeholder.atlassian.net"
jira_username    = "placeholder@example.com"
jira_api_token   = "placeholder-token"
jira_project_key = "SEC"

# Alerting
alert_email       = "karthickelumalai.2020@gmail.com"
additional_alert_emails = ["tamilselvan@infinitesol.com", "kelumalai@infinitesol.com"]
slack_webhook_url = ""

# ClamAV ECS Fargate
clamav_image  = "203733861310.dkr.ecr.us-east-2.amazonaws.com/capsa/clamav:1.5.2-debian13-slim-amd64"
clamav_port   = 3310
clamav_cpu    = 1024
clamav_memory = 2048

# Queue worker ECS Fargate — concurrent_scanner.py reads whole files into
# memory to hash + scan them, so this must comfortably exceed the largest
# file partners actually upload (default 1024MB OOM-killed on a 2GB file).
worker_cpu    = 2048
worker_memory = 8192

# Lambda
lambda_timeout = 300
lambda_memory  = 1024

# VPC — CAPSA dedicated VPC
vpc_id               = "vpc-0ac3943d4ec969d06"
subnet_ids           = ["subnet-01533d6ac6610011e", "subnet-0dec569410213fcb6"]
route_table_ids      = ["rtb-02d231b092370f3dd"]
security_group_ids   = []
ecs_assign_public_ip = false

# GuardDuty
guardduty_findings_lookback_minutes = 60

# Report schedules (UTC)
report_schedule_daily  = "cron(0 1 * * ? *)"
report_schedule_weekly = "cron(0 2 ? * SUN *)"

# Redis URL (for scan_trigger Lambda → ECS Redis)
redis_url = "redis://redis.capsa.internal:6379/0"

# SFTPGo
sftpgo_admin_password = "change-me-in-production"

# Public subnets (IGW-routed) — capsa-prod-public-rt (rtb-0de362215abb8562a)
# Used for the SFTPGo direct public IP and the upload-api ALB
public_subnet_ids = ["subnet-0d81da973011b3662", "subnet-089657d3b937ecbdc"]

# Dashboard login
dashboard_username           = "Infinitesol"
dashboard_password           = "Infinitesol@2026"
dashboard_session_secret_key = "5f3c82c8e44e19bf613a56340bfb079d825162e3eddc0218359023ca7c367dc2"
