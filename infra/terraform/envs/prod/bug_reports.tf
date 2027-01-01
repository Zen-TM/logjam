# The GitHub App the API files bug reports as (api/src/services/bugReportIssue.ts).
# It is installed on the private reports repository only, so this key cannot
# write to the code repository. Setup: docs/operations/bug-reports.md.
resource "aws_secretsmanager_secret" "bug_reports_app" {
  name        = "logjam/bug-reports-app"
  description = "GitHub App that files bug reports in the private reports repository, as JSON with appId and privateKey. Value set by hand, never in Terraform."
}
