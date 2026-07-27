variable "environment" {
  description = "Environment name for tagging"
  type        = string
}

variable "ecs_names" {
  description = "Map of ECS resource names from naming module"
  type        = map(string)
}

variable "log_group_names" {
  description = "Map of CloudWatch log group names"
  type        = map(string)
}

variable "subnet_ids" {
  description = "List of subnet IDs for ECS tasks"
  type        = list(string)
}

variable "clamav_service_sg_id" {
  description = "Security group ID for ClamAV service"
  type        = string
}

variable "redis_sg_id" {
  description = "Security group ID for Redis service"
  type        = string
}

variable "ecs_task_execution_role_arn" {
  description = "ARN of ECS task execution role"
  type        = string
}

variable "ecs_task_role_arn" {
  description = "ARN of ECS task role"
  type        = string
}

variable "clamav_image" {
  description = "ClamAV Docker image"
  type        = string
  default     = "203733861310.dkr.ecr.us-east-2.amazonaws.com/capsa/clamav:1.5.2-debian13-slim-amd64"
}

variable "scanner_image" {
  description = "CAPSA scanner Docker image"
  type        = string
  default     = "203733861310.dkr.ecr.us-east-2.amazonaws.com/capsa-scanner:enterprise"
}

variable "redis_image" {
  description = "Redis Docker image"
  type        = string
  default     = "203733861310.dkr.ecr.us-east-2.amazonaws.com/capsa/redis:7-alpine-amd64"
}

variable "clamav_port" {
  description = "ClamAV TCP port"
  type        = number
  default     = 3310
}

variable "clamav_cpu" {
  description = "ClamAV CPU units"
  type        = number
  default     = 1024
}

variable "clamav_memory" {
  description = "ClamAV memory MB"
  type        = number
  default     = 2048
}

variable "worker_cpu" {
  description = "Queue worker CPU units"
  type        = number
  default     = 512
}

variable "worker_memory" {
  description = "Queue worker memory MB"
  type        = number
  default     = 1024
}

variable "redis_cpu" {
  description = "Redis CPU units"
  type        = number
  default     = 256
}

variable "redis_memory" {
  description = "Redis memory MB"
  type        = number
  default     = 512
}

variable "ecs_assign_public_ip" {
  description = "Assign public IP to ECS tasks"
  type        = bool
  default     = true
}

variable "service_discovery_namespace_id" {
  description = "Service discovery namespace ID"
  type        = string
  default     = ""
}

variable "service_discovery_redis_id" {
  description = "Service discovery service ID for Redis"
  type        = string
  default     = ""
}

variable "redis_dns_name" {
  description = "DNS name for Redis"
  type        = string
  default     = "redis.capsa.internal"
}

variable "service_discovery_clamav_id" {
  description = "Service discovery service ID for ClamAV"
  type        = string
  default     = ""
}

variable "clamav_dns_name" {
  description = "DNS name for ClamAV"
  type        = string
  default     = "clamav.capsa.internal"
}

variable "aws_region" {
  description = "AWS region"
  type        = string
}

variable "routing_function_name" {
  description = "Routing engine Lambda function name"
  type        = string
}

# ── SFTPGo Variables ─────────────────────────────────────────────────────

variable "sftpgo_image" {
  description = <<-EOT
    SFTPGo Docker image. Must be built from docker/Dockerfile.sftpgo (not a
    vanilla drakkan/sftpgo image) - that build bakes in the s3_upload_hook.py
    post-upload hook and sftpgo.json/sftpgo-entrypoint.sh that push uploads to
    AWS_STAGING_BUCKET via the task role. A vanilla image will accept SFTP
    uploads but never forward them to S3.
  EOT
  type        = string
  default     = "203733861310.dkr.ecr.us-east-2.amazonaws.com/capsa/sftpgo:v2.7.4-amd64"
}

variable "sftpgo_port" {
  description = "SFTPGo SFTP port"
  type        = number
  default     = 2022
}

variable "sftpgo_cpu" {
  description = "SFTPGo CPU units"
  type        = number
  default     = 512
}

variable "sftpgo_memory" {
  description = "SFTPGo memory MB"
  type        = number
  default     = 1024
}

variable "sftpgo_sg_id" {
  description = "Security group ID for SFTPGo service"
  type        = string
}

variable "service_discovery_sftpgo_id" {
  description = "Service discovery service ARN for SFTPGo"
  type        = string
  default     = ""
}

variable "sftpgo_dns_name" {
  description = "DNS name for SFTPGo"
  type        = string
  default     = "sftpgo.capsa.internal"
}

variable "staging_bucket_name" {
  description = "Staging S3 bucket name for SFTPGo backend"
  type        = string
}

variable "sftpgo_task_role_arn" {
  description = "ARN of SFTPGo ECS task role (S3 + KMS only)"
  type        = string
}

variable "aws_account_id" {
  description = "AWS account ID for secrets manager ARN"
  type        = string
  default     = ""
}

# ── Upload API Variables ─────────────────────────────────────────────────

variable "vpc_id" {
  description = "VPC ID (for upload-api ALB target group)"
  type        = string
  default     = ""
}

variable "sftpgo_subnet_ids" {
  description = "Public subnets for SFTPGo (direct public IP requires an IGW route)"
  type        = list(string)
  default     = []
}

variable "sftpgo_assign_public_ip" {
  description = "Assign a public IP directly to the SFTPGo task"
  type        = bool
  default     = true
}

variable "alb_subnet_ids" {
  description = "Public subnets for the upload-api internet-facing ALB"
  type        = list(string)
  default     = []
}

variable "upload_api_alb_sg_id" {
  description = "Security group ID for the upload-api ALB"
  type        = string
  default     = ""
}

variable "upload_api_service_sg_id" {
  description = "Security group ID for the upload-api ECS service"
  type        = string
  default     = ""
}

variable "upload_api_task_role_arn" {
  description = "ARN of upload-api ECS task role (S3 incoming/ prefix only)"
  type        = string
  default     = ""
}

variable "upload_api_cpu" {
  description = "Upload API CPU units"
  type        = number
  default     = 256
}

variable "upload_api_memory" {
  description = "Upload API memory MB"
  type        = number
  default     = 512
}
