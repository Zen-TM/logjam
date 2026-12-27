# Bug reports

Someone signed in to Logjam Web or Logjam GPS can choose **Report a bug** and
send a report without a GitHub account. The API files it as an issue in a
private repository, `Zen-TM/logjam-bug-reports`, because a report may name a
real place. The maintainer reviews it there and publishes the ones worth a
public issue.

Until the setup below is done, and whenever GitHub refuses a report, the API
emails it to `SUPPORT_EMAIL` instead. If neither works, the person is told their
report was not sent. Nothing is stored in Logjam's database.

## Handle a report

1. Read the issue. Only its text below the line
   `=== Published from here down ===` can become public.
2. Edit the title and that text: take out place names, coordinates, people and
   anything else that identifies someone. The title starts as the first words
   of the report.
3. Add the label `publish`, signed in as the repository's owner: anyone else's
   label does nothing. A workflow copies the issue to `Zen-TM/logjam` with
   the labels `bug` and `triage`, comments with the link and closes the report.
   GitHub keeps the edit history on the private issue only.

For a report that should not be public, close it.

To answer the reporter, send a message to the username at the top of the issue
with `--to` ([announcements.md](announcements.md#send-it)). It arrives in their
Logjam inbox.

## Set it up

You need admin access to the `Zen-TM` account and AWS access in
`ap-southeast-2`. Merging the Terraform creates the empty secret first.

1. Make the private repository, its label and its workflow, from the root of
   this repository:

   ```sh
   gh repo create Zen-TM/logjam-bug-reports --private --add-readme
   gh label create publish --repo Zen-TM/logjam-bug-reports \
     --description "Reviewed: copy to the public repository"
   gh api --method PUT \
     repos/Zen-TM/logjam-bug-reports/contents/.github/workflows/publish.yml \
     -f message="ci: publish a reviewed report" \
     -f content="$(base64 < infra/bug-reports/publish.yml | tr -d '\n')"
   ```

2. [Create a GitHub App](https://github.com/settings/apps/new) named, say,
   `logjam-bug-reports`. Turn its webhook off, and give it one repository
   permission: **Issues**, read and write. Generate a private key, which
   downloads a `.pem` file, and note the App ID.
3. On the App's **Install App** page, install it on `logjam-bug-reports` only.
4. Store the App's id and key, then delete the `.pem` file:

   ```sh
   jq -n --arg appId "<App ID>" --rawfile privateKey <file>.pem \
     '{appId: $appId, privateKey: $privateKey}' > app.json
   aws secretsmanager put-secret-value --secret-id logjam/bug-reports-app \
     --secret-string file://app.json
   rm app.json <file>.pem
   ```

   The API reads the secret for each report, so it needs no restart.
5. Create a
   [fine-grained token](https://github.com/settings/personal-access-tokens/new)
   for `Zen-TM/logjam` only, with **Issues** read and write, and give it to the
   workflow. When the token expires, publishing fails until you repeat this step:

   ```sh
   gh secret set PUBLIC_REPO_TOKEN --repo Zen-TM/logjam-bug-reports
   ```

6. Send a report from Logjam Web and check that an issue appears. If an email
   arrives instead, the API's log line `bug_report_issue_failed` says which step
   GitHub refused.

The API refuses to file a report if the repository is not private.
