# Data breach response

Use this when someone may have seen, taken or been sent user data they should
not have, or when a copy of it is lost. One person runs Logjam, so every
decision here is yours. Work through the steps in order. Not sure it counts?
Start anyway.

This is a working guide, not a promise to users. What Logjam promises is in the
[privacy policy](https://logjam.earth/privacy.html).

**If data is leaking now, [take the API offline](#take-the-api-offline) first.**
It destroys no evidence.

## 1. Start the log

Write down the time and how you found out. This is when the 30-day clock starts.
Copy the [breach log](#breach-log) somewhere private and fill it in as you go.

Keep all of it out of this repository's issues, pull requests and commit
messages, which are public. A code flaw can be worked on in a private
[security advisory](https://github.com/Zen-TM/logjam/security/advisories), with
no user data in it.

## 2. Save the evidence

Do this before you restart, replace, stop or delete anything. Use the
maintainer's AWS credentials, set `AWS_REGION` and `IID` as in
[brain.md](operations/brain.md#getting-a-shell), and work in a private folder on
an encrypted disk, from the repository root. `terraform output` needs a
`terraform init` first. These commands have not been run on prod.

```sh
# Both of the brain's disks, as they are now. This is a full copy of the database.
aws ec2 create-snapshots --instance-specification InstanceId="$IID" \
  --description "incident $(date -u +%Y-%m-%dT%H:%MZ)"

# The logs that expire after 14 days.
aws logs tail /logjam/brain/api --since 14d --format short > api.log
aws logs tail /logjam/brain/postgres --since 14d --format short > postgres.log
aws s3 sync "s3://$(terraform -chdir=infra/terraform/envs/prod output -raw s3_bucket_access_logs)" access-logs/
```

In the AWS console, save the WAF's sampled requests for the web ACL of every
CloudFront distribution too: they hold IP addresses, and AWS keeps them for
about three hours.

The write-once audit bucket needs no saving. Nobody can delete from it for 365
days.

### What the records can show

| Record | Shows | Does not show |
|---|---|---|
| CloudTrail, in the audit bucket | Who used the AWS account, every sign-up and sign-in (IP address, device and the account's `sub`), every read of a photo, topo file or backup, disk snapshots, and shells opened on the brain | What was typed in a shell. A read through a download link names the API, with the reader's IP address but not their account |
| Database audit, in the audit bucket and `/logjam/brain/postgres` | Every connection, every write, and every read by the superuser, without values | **Reads by the API's own role.** Someone using the API or its password can read without a record of what they read |
| API log, `/logjam/brain/api` | Time, method, path and status of each request | Which user or IP address made it |
| S3 access logs | Who fetched which file, by IP address | Fetches AWS failed to log or logged late |

No record is not proof that nothing was read. If you cannot show who was
affected, count everyone whose data was within reach.

## 3. Stop it

Find the row that fits. More than one may.

| What happened | Do this |
|---|---|
| Logjam shows people data that isn't theirs | [Take the API offline](#take-the-api-offline). If a release caused it, [roll back](operations/rollback.md) |
| One account was taken over | [Sign that user out everywhere](#sign-a-user-out) |
| A file link leaked | A link lasts from an hour to a day and can't be cancelled alone. If that is too long, [revoke the brain's sessions](#revoke-the-brains-sessions) |
| Your AWS access was used or lost | From a clean device: change the password and MFA, delete the access keys, revoke sessions, then look in CloudTrail for users, keys, roles and snapshots you didn't make |
| Someone got onto the brain | Stop the instance (`aws ec2 stop-instances --instance-ids "$IID"`). Treat every secret it could read as leaked. Replace the host, don't clean it |
| A secret leaked | [Replace it](#replace-a-secret) |
| Your GitHub account or a workflow was taken over | Revoke sessions, tokens and keys, stop running workflows, and check what was merged and deployed. [architecture.md](architecture.md#how-a-change-reaches-prod) lists what each workflow can reach |
| A provider was breached (AWS, Resend, Expo, Sentry, the mail host) | Replace the key it held. What each one receives is in the [privacy policy](https://logjam.earth/privacy.html). Then assess it as your own breach |

If someone has a copy by mistake, ask them in writing to delete it and to
confirm that they have, and that they didn't pass it on. Keep the reply.

### Take the API offline

This stops Logjam Web, sync and new file links. Links already handed out keep
working until they expire. Logjam GPS keeps its own copy and syncs later. Not
yet run on prod; `brain` is the helper in
[brain.md](operations/brain.md#getting-a-shell).

```sh
brain 'systemctl stop brain-release.timer brain-release.service; docker stop brain-api-1'
```

The timer has to stop too, or it starts the API again within 30 seconds. A
reboot also starts it, so for a longer outage merge `brain_serving = false` in
`infra/terraform/envs/prod/brain.auto.tfvars`. Expect the brain's alarms to
fire. To undo it: `brain 'systemctl start brain-release.timer'`.

### Sign a user out

Find the username in the Cognito console by email address, then:

```sh
aws cognito-idp admin-user-global-sign-out --username '<username>' \
  --user-pool-id "$(terraform -chdir=infra/terraform/envs/prod output -raw cognito_user_pool_id)"
```

A token already issued still works for up to an hour. A new password does not
end old sessions ([why](decisions/0041-a-session-lasts-ten-years-and-sign-out-everywhere-ends-it.md)),
so do both: sign them out, then have them reset it. If their email account was
taken over as well, disable the user until you have reached them another way.

### Replace a secret

Secret values are set by hand in AWS Secrets Manager, in the console so that
they stay out of your shell history.

- **Email (Resend) key:** make a new one in Resend, put it in
  `logjam/resend-api-key`, restart the API (`brain 'docker restart brain-api-1'`)
  and delete the old one. The function that sends sign-in codes can hold the old
  key for a while, so check that a password reset still arrives.
- **Database password:** put a new one in `logjam/app-db-password`, then set the
  same password on the `logjam_app` role, the way `infra/brain/host/boot.sh`
  does on a first boot. Nothing does this for you. Restart the API, because open
  connections outlive a password change.
- **CloudFront's origin secret:** a pull request. The steps are in
  `infra/terraform/envs/prod/origin_verify.tf`.
- **Update signing key:** needs a new Logjam GPS build
  ([ADR 0057](decisions/0057-ota-updates-are-served-from-our-own-bucket-and-api-and-signed-at-publish.md)).

The API's role is temporary credentials from AWS. There is no key to replace,
only sessions to revoke.

### Revoke the brain's sessions

IAM console → Roles → `logjam-brain` → Revoke sessions. Every file link handed
out so far stops working, and so do stolen copies of the role's credentials. The
brain itself is cut off too, including its backups and possibly your shell,
until it gets new credentials. This has not been rehearsed: finish what you need
the shell for first, and check that backups resume afterwards.

## 4. Decide whether it is serious

You have to notify when both are true:

1. Someone saw or was sent personal information without permission, or it was
   lost and that is likely to happen.
2. A reasonable person would say serious harm to **any** of those people is
   likely. Harm can be physical, psychological, financial or to reputation.

Weigh what the data was, who has it or could get it, whether it was protected,
and what they could do with it.

| Treat as serious | Probably not serious |
|---|---|
| Unpublished places tied to a person | A place that person already publishes |
| Trips or tracks that show where someone lives, or when they go somewhere | A username on its own |
| Plan answers: emergency contacts, phone numbers, health details | Encrypted data, where the key is safe |
| Passwords, codes or a taken-over account | Something a friend saw by mistake, and confirmed deleting |
| The whole database or a backup | |
| Anyone hostile has it, or you don't know who does | |

- **Serious:** go to step 5 now. You don't need the full story first.
- **Fixed before any harm:** if what you did means serious harm is no longer
  likely, you don't have to notify. Write down why.
- **Still unsure:** keep investigating, quickly. Take all reasonable steps to
  finish within 30 days of first suspecting it. That is a limit, not a target.
- **Unsure at the end:** notify.

Work out who is affected by counts and ids; open someone's content only if you
can't decide without it. Remember people who aren't users: a plan's answers can
name a safety contact.

**Call a privacy lawyer** if someone could be physically hurt, if health details
got out, if anyone threatens a claim, or if you are leaning towards not
notifying about something in the left column. Don't hold up a warning people
need while you wait.

## 5. Tell people

Do this as soon as practicable. Aim for within 72 hours of deciding it is
serious. If anyone is in danger now, warn them first, and call 000 if a life is
at risk.

### Write the statement

One statement does for both the regulator and the people affected. The first
four parts are what the law requires.

> **Subject: Your Logjam data was exposed**
>
> **Who we are.** Logjam, run by [operator's name]. Reply to this email or write
> to support@logjam.earth.
>
> **What happened.** On [date], [someone was able to …]. We found out on [date].
> It [was stopped on …].
>
> **What was exposed.** Your [email address, places and their coordinates, trip
> dates, plan answers …]. [What was not.]
>
> **What you should do.** [Choose what fits: reset your password, then use Sign
> out everywhere. Be wary of emails that claim to be from Logjam; we never ask
> for your password. Think about who could use the places or dates that were
> exposed. Tell anyone whose details you put in a plan's form.]
>
> **What we are doing.** [Fixed …, still looking into …, next update by …]
>
> You can complain to us, or to the Office of the Australian Information
> Commissioner at oaic.gov.au.

Say what you know and what you don't. Name the kinds of data, never the places
themselves: email leaves Australia and can be forwarded.

### Tell the OAIC

Lodge the statement with the
[Notifiable Data Breach form](https://www.oaic.gov.au/privacy/notifiable-data-breaches/report-a-data-breach).
Say that Logjam is a small operator following the scheme voluntarily. Send what
you have; you can add to it later. The enquiries line is 1300 363 992,
Monday to Thursday, 10 am to 4 pm.

### Tell the people affected

Do this as soon as the statement is ready. Don't wait for the OAIC to reply.

- **Some users:** email each one from the support mailbox, one message per
  person. Get the addresses in an interactive shell on the brain, not with the
  `brain` helper, because AWS keeps the helper's output for 30 days:

  ```sh
  docker exec -it brain-postgres-1 psql -U postgres -d logjam \
    -c "select username, email from users where id in ('<id>', '<id>')"
  ```

- **Everyone, or too many to do by hand:** [email them all](#email-every-user),
  and send an [announcement](operations/announcements.md) too. The announcement
  reaches every inbox, with a push to phones that allow it, but people can only
  read it once the API is back.
- **People who aren't users:** call or text if you have their number. Otherwise
  ask the user who added them to pass it on.
- **People you can't reach:** publish the statement on logjam.earth and spread
  the word where canyoners will see it. This is required if telling people
  directly isn't practicable, and it is the way to reach everyone while the API
  is offline.

### Email every user

This sends each person their own email, so nobody sees another address. It works
with the API offline. It has been run against a stand-in for Resend, never on
prod.

1. If the Resend key may have leaked, [replace it](#replace-a-secret) first.
2. In Resend, check the plan. The free one sends
   [100 emails a day](https://resend.com/docs/knowledge-base/account-quotas-and-limits),
   and sign-up and password reset codes count towards that. For more than about
   50 people, move to a paid plan before you send, or nobody can reset their
   password.
3. Open an interactive shell on the brain
   ([brain.md](operations/brain.md#getting-a-shell)) and become root. Working
   there keeps the addresses off your own computer. Get the addresses, adding a
   `where` if only some people are affected:

   ```sh
   cd "$(mktemp -d)"
   docker exec brain-postgres-1 psql -U postgres -d logjam -At \
     -c "select email from users order by id" > to.txt
   wc -l to.txt
   cat > message.txt   # paste the statement: subject on line 1, then the rest. Ctrl-D ends it
   ```

4. Paste this in:

   ```sh
   cat > send.py <<'PY'
   import hashlib, json, os, sys, time, urllib.error, urllib.request

   subject, body = open("message.txt", encoding="utf-8").read().strip().split("\n", 1)
   people = [a.strip() for a in open(sys.argv[1], encoding="utf-8") if a.strip()]
   print(f"{len(people)} people. Subject: {subject}")
   if sys.argv[2:] != ["--yes"]:
       sys.exit("Nothing sent. Add --yes to send.")
   for i in range(0, len(people), 100):
       data = json.dumps([{
           "from": "Logjam <noreply@notifications.logjam.earth>",
           "reply_to": "support@logjam.earth",
           "to": [person], "subject": subject, "text": body.strip(),
       } for person in people[i:i + 100]]).encode()
       request = urllib.request.Request("https://api.resend.com/emails/batch", data, {
           "Authorization": "Bearer " + json.loads(os.environ["RESEND_SECRET"])["apiKey"],
           "Content-Type": "application/json",
           "User-Agent": "logjam",
           # The same batch sent again within 24 hours is not delivered twice.
           "Idempotency-Key": hashlib.sha256(data).hexdigest(),
       })
       try:
           urllib.request.urlopen(request, timeout=30).read()
       except urllib.error.HTTPError as error:
           sys.exit(f"Stopped at line {i + 1} of {sys.argv[1]}: {error.code} {error.read().decode()}")
       print(f"sent {min(i + 100, len(people))}")
       time.sleep(0.2)
   PY
   export RESEND_SECRET="$(aws secretsmanager get-secret-value --region ap-southeast-2 \
     --secret-id logjam/resend-api-key --query SecretString --output text)"
   ```

5. Send it to yourself and read it in your mailbox. Then check the count, and
   send it to everyone:

   ```sh
   echo 'you@example.com' > me.txt
   python3 send.py me.txt --yes
   python3 send.py to.txt         # counts, sends nothing
   python3 send.py to.txt --yes
   ```

If it stops, fix what it names and run the last command again within 24 hours,
without changing the message or the lines already sent. One bad address refuses
its whole batch of 100. A jump from a few emails to thousands can land in spam,
so with more than a few thousand people, send to those at most risk first.

Look in Resend for bounces, and treat those as people you can't reach. Then
delete the folder: it holds every address.

### Check for rules outside Australia

If anyone affected is in the EU, the UK or New Zealand, check that country's
rules the same day. Where the GDPR applies, its regulator has to hear within 72
hours of you becoming aware of the breach.

## 6. Close it

- Fix the cause, with a test that fails without the fix. Publish the security
  advisory once the fix is live.
- Send the update you promised, and correct anything the statement got wrong.
- Keep the breach log. Delete the snapshots, downloaded logs and address lists
  once the breach and any complaint are finished. They hold user data for longer
  than the privacy policy's normal limits, so keep only what the breach needs.
- Correct this page where it slowed you down.

## Breach log

Fill this in even if you decide not to notify.

```text
First suspected (date, time, how):
30 days from then:
What happened, and when it started and stopped:
Data involved (kinds, not contents):
People affected (how many, how you worked it out, any outside Australia):
Evidence saved (what, where, when):
Actions (time, what, result):
Serious harm likely? (yes/no, why, date and time decided):
If not notifying, why:
OAIC told (date, time, reference):
People told (date, how, how many, who couldn't be reached):
Lawyer, police or others contacted:
Cause and fix:
Evidence deleted (date):
```

## The rules behind this

The Notifiable Data Breaches scheme is Part IIIC of the
[Privacy Act 1988](https://www.legislation.gov.au/C2004A03712/latest/text). This
page follows the Act as in force on 10 December 2026. The parts used most are
sections 26WE to 26WG (what counts), 26WH (the 30-day assessment), 26WK (the
statement) and 26WL (telling people).

The Act exempts most businesses turning over $3 million or less a year (section
6D). Logjam relies on that, so the scheme is not a legal duty for it today. It
follows the scheme because the
[privacy policy](https://logjam.earth/privacy.html) promises to. That promise
doesn't bring Logjam under the Act; registering with the OAIC to be covered
(section 6EA) would.

Check this again if Logjam starts earning from people's data, offers anything
like a health service, or the Act changes. A draft bill published in August 2026
would give covered organisations 72 hours to tell the OAIC.
