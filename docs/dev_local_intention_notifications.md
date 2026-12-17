# Test intention notifications locally

This guide tests an action notification from a local Broker instance through
Mailpit, a local SMTP server with a web inbox. Mailpit captures messages instead
of delivering them to real inboxes.

## 1. Start the local environment

Complete the [local development setup](./development.md), including OIDC,
MongoDB and Vault. Start the infrastructure from the repository root:

```bash
podman kube play infra.yml
```

Skip this command if the Broker pod is already running.

For a new local database, follow the bootstrap steps in the development guide.
Do not rerun `scripts/mongo-setup.sh` on an existing database just for this
test: it resets collections. Vault runs in development mode, so rerun
`scripts/vault-setup.sh` after restarting Vault.

The examples below use `http://localhost:3000` and the sample `localhost`
Broker Account, `vault` project and `nr-broker` service. They assume the sample
data was loaded; substitute an existing account and service if your local data
differs. To deliver a notification, the action must reference an existing
service with a vertex. A missing service or vertex does not block the intention,
but the notification cannot be delivered.

## 2. Add the notification configuration

From the repository root, connect explicitly to the local MongoDB instance:

```bash
mongosh --host 127.0.0.1 --port 27017 -u mongoadmin -p \
  --authenticationDatabase admin brokerDB \
  scripts/db/add-intention-channel-notifications.js
```

Enter the local MongoDB password when prompted. The default local credentials
are in `infra.yml`. The script adds the `smoke-test` watch channel and the
deployment notification template to the service collection configuration if
missing. Channels may set a custom `template` key; the `application-deployed`
channel uses the `intention-deployment-notification` template, and channels
without a custom template use the default `intention-event-notification`
template. Both are loaded by `scripts/mongo-setup.sh` when the database is
bootstrapped.

## 3. Start Mailpit and the local Broker

Start Mailpit once:

```bash
podman run -d --name broker-mailpit \
  -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 \
  docker.io/axllent/mailpit:latest
```

If the container already exists, use `podman start broker-mailpit` instead.
Check the inbox at [http://localhost:8025](http://localhost:8025). Mailpit
captures mail even when the recipient has a real email address.

In the terminal that will start the backend, set the SMTP configuration before
starting it:

```bash
export NOTIFICATION_EMAIL_HOST=127.0.0.1
export NOTIFICATION_EMAIL_PORT=1025
export NOTIFICATION_EMAIL_FROM=broker@example.test
export NOTIFICATION_EMAIL_SECURE=false
export QUEUE_PROCESSING=all

cd api
npm run watch
```

These settings assume the backend runs on the host. Ensure your local
environment setup does not override them. Restart the backend after changing
them; exporting variables in a different terminal does not change a running
process. If using a separate notification worker, configure SMTP on that worker
and enable `notification-coms` there instead. See the
[communication queue guide](./operations_communication_queue.md).

Build and run the UI as described in the development guide, then sign in to
the local instance at [http://localhost:3000](http://localhost:3000).

## 4. Set up a recipient and account token

1. In the local Broker UI, open the target service. Select **Watch → Custom**,
   enable **Smoke test → Failure**, and save. An existing explicit watch
   overrides default watches; enabling a new channel requires updating it.
2. Ensure the watching local user has an email address. This is the recipient;
   the user named in the intention does not automatically receive a message.
3. Open an authorized local Broker Account and generate an access token. The
   account must be permitted to act on the target service. See
   [Broker Account Tokens](./dev_account_token.md).
4. Use `hgoddard@idp` as the intention user when following the sample setup;
   it is already present in the local sample data. If using different local
   data, choose a user that exists there. See
   [Intention User Reference](./dev_intention_user.md).

Keep tokens private. In the terminal where you will run the requests, paste the
Broker Account token without echoing it:

```bash
printf 'Broker Account token: '
read -rs BROKER_JWT
printf '\n'
```

## 5. Open and close an intention

Keep `hgoddard@idp` as written when using the sample data; change the service
details only if your local data differs. This example uses the local sample
service's `production` environment; it does not contact the production Broker.
The request deliberately omits the optional trigger and URL so it also tests
that the email template handles their absence.

```bash
unset RESPONSE INTENTION_TOKEN
if RESPONSE=$(curl --fail-with-body -sS \
  -X POST http://localhost:3000/v1/intention/open \
  -H "Authorization: Bearer $BROKER_JWT" \
  -H 'Content-Type: application/json' \
  -d '{
    "event": {"provider": "local-test", "reason": "Test notification"},
    "user": {"name": "hgoddard@idp"},
    "actions": [{
      "action": "package-configure",
      "id": "smoke-test",
      "channel": "smoke-test",
      "provision": [],
      "service": {
        "name": "nr-broker",
        "project": "vault",
        "environment": "production"
      }
    }]
  }'); then
  if INTENTION_TOKEN=$(printf '%s' "$RESPONSE" | jq -er '.token'); then
    echo 'Intention opened.'
  else
    echo 'The response did not contain an intention token.' >&2
  fi
else
  printf 'Intention open failed: %s\n' "$RESPONSE" >&2
fi
```

Only continue if the intention opened. Close it with a failure outcome to match
the smoke-test subscription:

```bash
curl --fail-with-body -sS -X POST \
  'http://localhost:3000/v1/intention/close?outcome=failure' \
  -H "x-broker-token: $INTENTION_TOKEN"
```

The close request uses the intention token from the open response, **not** the
Broker Account token. Closing enqueues the notification; processing and
delivery happen separately.

## 6. Verify and troubleshoot

Open [Mailpit](http://localhost:8025). A smoke-test failure email should appear
for the subscribed user. Its subject and body should identify the service and
failure outcome. The optional trigger and job URL should be absent.

If no email appears:

1. Check that Mailpit is running with `podman ps --filter name=broker-mailpit`
   and that the notification worker uses the Mailpit SMTP settings.
2. Confirm the intention closed with `failure`, the user has a saved
   `smoke-test` / `failure` watch on the same service, and the local user has
   an email address.
3. Check Broker and worker logs and the communication audit log for queue,
   recipient-resolution, template-rendering or SMTP errors. A completed queue
   job does not guarantee delivery. Without SMTP configuration, Broker uses a
   dummy communication service that logs notifications instead.
4. Verify the setup script ran against the local `brokerDB` and that the
   `intention-event-notification` communication template exists in the
   database (the default used by channels without a custom template), then
   open and close a new intention. Fixing a template does not resend a
   previous failed notification.

If MongoDB does not start, inspect `podman logs --tail 20 broker-mongo` and
check the VM kernel with `podman machine ssh uname -r`. Some MongoDB versions
cannot start on Linux kernels 6.19 through 7.0.13; see the
[MongoDB production notes](https://www.mongodb.com/docs/manual/administration/production-notes/)
before updating the VM or MongoDB image. Do not remove the data volume as a
troubleshooting shortcut.

Additional checks:

- An unconfigured `channel` should be accepted when opening. A notification
  requires matching watch preferences and recipients.
- Two actions with the same service and channel should produce one channel
  notification; actions for different services can request notifications
  independently.
- A package-installation action without a custom channel notifies the
  `application-deployed` channel; a custom `channel` overrides that default.
- Closing with `success` should not match the `smoke-test` failure watch.
- From `api/`, run `npm test -- src/intention/intention.service.spec.ts`
  to test notification queueing, channel resolution and deduplication.

When finished, stop Mailpit with `podman stop broker-mailpit`. To stop the
Broker infrastructure without removing its data volumes, run
`podman kube down infra.yml` from the repository root; do not use `--force`.
