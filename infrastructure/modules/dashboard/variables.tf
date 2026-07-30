variable "environment" {
  description = "Environment name"
  type        = string
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

variable "aws_account_id" {
  description = "AWS account ID"
  type        = string
}

variable "subnet_ids" {
  description = "Subnet IDs for the dashboard Lambda's VPC config"
  type        = list(string)
}

variable "security_group_ids" {
  description = "Security group IDs for the dashboard Lambda's VPC config"
  type        = list(string)
}

variable "staging_bucket_id" {
  description = "Staging S3 bucket name"
  type        = string
}

variable "staging_bucket_arn" {
  description = "Staging S3 bucket ARN"
  type        = string
}

variable "clean_bucket_id" {
  description = "Clean S3 bucket name"
  type        = string
}

variable "clean_bucket_arn" {
  description = "Clean S3 bucket ARN"
  type        = string
}

variable "quarantine_bucket_id" {
  description = "Quarantine S3 bucket name"
  type        = string
}

variable "quarantine_bucket_arn" {
  description = "Quarantine S3 bucket ARN"
  type        = string
}

variable "sftpgo_dns_name" {
  description = "Internal service-discovery DNS name for the SFTPGo service"
  type        = string
}

variable "sftpgo_admin_password" {
  description = "SFTPGo admin password"
  type        = string
  sensitive   = true
}

variable "dashboard_username" {
  description = "Login username for the operations dashboard"
  type        = string
  sensitive   = true
}

variable "dashboard_password" {
  description = "Login password for the operations dashboard"
  type        = string
  sensitive   = true
}

variable "dashboard_session_secret_key" {
  description = "Secret key used to sign the dashboard's session cookie"
  type        = string
  sensitive   = true
}
