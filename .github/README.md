# CAPSA CI/CD Pipeline Documentation

This directory contains the GitHub Actions workflows for the CAPSA File Scanning Solution CI/CD pipeline.

## Workflows Overview

### 1. CI Pipeline (`.github/workflows/ci.yml`)
**Triggers:** Push to `main`/`develop`, Pull Requests to `main`/`develop`, Manual dispatch

**Jobs:**
- **Lint & Format Check** - Ruff, Black, isort, Flake8
- **Type Checking** - MyPy with strict mode
- **Unit & Integration Tests** - Pytest with coverage (Redis service)
- **Security Scanning** - Bandit, Safety, pip-audit, Trivy, Semgrep
- **Docker Build & Test** - Build and test Docker images
- **Dashboard Build & Test** - Build and test Dashboard UI
- **Lambda Package Validation** - Validate Lambda function packages
- **Terraform Validate & Format** - Format check, init, validate, plan

### 2. CD Pipeline (`.github/workflows/cd.yml`)
**Triggers:** Push to `main`, Tags (`v*`), Manual dispatch

**Jobs:**
- **Build & Push Docker Images** - Multi-arch builds to ECR/GHCR
- **Deploy Infrastructure (Terraform)** - Manual approval for staging/production
- **Deploy to ECS** - Blue/green deployment to ECS services
- **Deploy Lambda Functions** - Update Lambda function code
- **Deploy Dashboard Lambda** - Update Dashboard Lambda
- **Smoke Tests** - Health checks and integration tests
- **Notifications** - Success/failure notifications

### 3. Docker Build & Publish (`.github/workflows/docker.yml`)
**Triggers:** Push to `main`, Tags (`v*`), PRs to `main`, Manual dispatch

**Jobs:**
- **Build Scanner Image** - Single-arch build with Trivy scanning
- **Build Dashboard Image** - Single-arch build with Trivy scanning
- **Multi-Arch Build (Release)** - linux/amd64, linux/arm64 for releases
- **Sign Images (Cosign)** - Keyless signing for releases
- **Generate SBOM** - SPDX format SBOMs for releases

### 4. Terraform Infrastructure (`.github/workflows/terraform.yml`)
**Triggers:** Push to `main` (infrastructure changes), Manual dispatch

**Jobs:**
- **Terraform Plan** - Plan infrastructure changes
- **Terraform Apply** - Apply with manual approval for production
- **Drift Detection** - Scheduled drift detection

## Required Secrets

### AWS Credentials
| Secret | Description |
|--------|-------------|
| `AWS_ACCESS_KEY_ID` | AWS access key for deployment |
| `AWS_SECRET_ACCESS_KEY` | AWS secret key for deployment |
| `AWS_DEFAULT_REGION` | AWS region (e.g., `us-east-1`) |

### Application Secrets
| Secret | Description |
|--------|-------------|
| `SFTPGO_ADMIN_PASSWORD` | SFTPGo admin password |
| `JIRA_API_TOKEN` | Jira API token for integration |
| `DEFECTDOJO_API_KEY` | DefectDojo API key |
| `ALERT_EMAIL` | Email for security alerts |

### Container Registry (Optional)
| Secret | Description |
|--------|-------------|
| `GHCR_TOKEN` | GitHub Container Registry token (auto-provided) |

## Required Environments

Configure these environments in GitHub repository settings:
- `staging` - Staging environment
- `production` - Production environment (requires approval)

## Branch Protection Rules

Recommended branch protection for `main`:
- Require status checks to pass before merging
- Required checks: `lint`, `type-check`, `test`, `security`, `docker-build`, `terraform-validate`
- Require pull request reviews
- Require linear history
- Include administrators

## Local Development

### Run CI checks locally:
```bash
# Linting
ruff check src/ tests/ lambda_functions/ dashboard_ui/ scripts/
black --check src/ tests/ lambda_functions/ dashboard_ui/ scripts/
isort --check-only src/ tests/ lambda_functions/ dashboard_ui/ scripts/

# Type checking
mypy src/ lambda_functions/ dashboard_ui/ --strict

# Tests
pytest tests/ -v --cov=src --cov=lambda_functions --cov=dashboard_ui

# Security
bandit -r src/ lambda_functions/ dashboard_ui/ scripts/
safety check -r requirements.txt
pip-audit -r requirements.txt
```

### Run Terraform locally:
```bash
cd infrastructure
terraform init
terraform plan -var-file=terraform.tfvars
terraform apply -var-file=terraform.tfvars
```

### Build Docker images locally:
```bash
# Scanner
docker build -t capsa-scanner:local -f docker/Dockerfile .

# Dashboard
docker build -t capsa-dashboard:local -f docker/Dockerfile ./dashboard_ui
```

## Deployment Process

### Staging Deployment (Automatic)
1. Push to `main` branch
2. CI pipeline runs automatically
3. CD pipeline builds and deploys to staging
4. Smoke tests run automatically

### Production Deployment (Manual)
1. Create a release tag: `git tag v1.0.0 && git push origin v1.0.0`
2. Or manually trigger CD workflow with `environment: production`
3. Approve production deployment in GitHub Actions
4. Infrastructure changes require separate Terraform workflow approval

### Infrastructure Changes
1. Modify Terraform files in `infrastructure/`
2. Push to `main` or create PR
3. Terraform workflow runs plan
4. Manually trigger Terraform workflow with `apply: true` for staging
5. For production, use Terraform workflow with `environment: production`

## Monitoring & Observability

- **GitHub Actions** - Workflow runs and logs
- **AWS CloudWatch** - ECS service logs, Lambda logs, metrics
- **Trivy/Semgrep** - Security findings in GitHub Security tab
- **Codecov** - Test coverage reports
- **Dependabot** - Automated dependency updates

## Troubleshooting

### Common Issues

1. **Docker build fails** - Check Dockerfile syntax, base image availability
2. **Terraform plan fails** - Verify AWS credentials, check tfvars values
3. **ECS deployment fails** - Check task definition, service health checks
4. **Lambda deployment fails** - Verify function exists, check package size limits
5. **Tests fail** - Check Redis service availability, review test logs

### Debugging Tips

- Use `workflow_dispatch` to manually trigger workflows with debug logging
- Check GitHub Actions logs for detailed error messages
- Use `aws ecs describe-services` to check ECS service status
- Use `aws lambda get-function` to verify Lambda deployments

## Security Considerations

- All secrets stored in GitHub Secrets (encrypted)
- OIDC authentication for AWS (no long-lived keys in workflows)
- Trivy scanning on every build
- Semgrep static analysis on every PR
- Cosign signing for release images
- SBOM generation for supply chain security
- Dependabot for automated dependency updates

## Customization

### Adding New Lambda Functions
1. Add function to `lambda_functions/`
2. Update CD workflow `deploy-lambda` job
3. Add Terraform module in `infrastructure/modules/lambda/`

### Adding New ECS Services
1. Add service to Terraform ECS module
2. Update CD workflow `deploy-ecs` job
3. Add health check endpoints

### Modifying Test Suite
1. Add tests to `tests/`
2. Update CI workflow `test` job if new dependencies needed
3. Ensure coverage thresholds are met

## Support

For issues with the CI/CD pipeline:
1. Check GitHub Actions workflow logs
2. Review this documentation
3. Check AWS CloudWatch logs for deployment issues
4. Contact platform team for infrastructure issues