# Communication Setup

The communication module in the NR Broker backend updates users about events that occur with collection objects that they are connected to.

## How it works

Users are connected to collection objects in NR Broker's graph. Any collection object can act as a source of a communication event that is then sent out to upstream users with (optionally) the relevant roles on their team.

As an example, a deployment might trigger an event on that service that moves up through the graph to find tester role users so that they can begin testing.

Communication events are all queued and then processed by the node that pulls the event off the queue.

For details on how the communication queue processes events and resolves user subscriptions, see [Communication Queue](/operations_communication_queue.md).

## Modifying Templates

Each event uses [EJS](https://ejs.co) templates to render the text and subject of the communication. These templates are stored in the `communicationTemplate` MongoDB collection and can be modified to suit your needs.

### Template Structure

Each template document has the following fields:

| Field | Type | Description |
|-------|------|-------------|
| `key` | string | Unique identifier for the template (e.g., `test`, `deployment-notification`) |
| `email` | string | EJS template for the email body (HTML) |
| `subject` | string | EJS template for the email subject line |

### Available Context Variables

When rendering templates, the following variables are available:

- `user` — the recipient user object (includes `email`, `name`, etc.)
- `brokerUrl` — the base URL of the Broker instance
- Additional context depends on the event type and is passed by the queuing code

### Managing Templates

Templates can be managed directly in MongoDB:

```javascript
// View all templates
db.communicationTemplate.find()

// Update a template
db.communicationTemplate.updateOne(
  { key: 'deployment-notification' },
  { $set: { email: '<h1>Deployment Complete</h1>...', subject: 'Deployment: {{context.serviceName}}' } }
)

// Insert a new template
db.communicationTemplate.insertOne({
  key: 'my-custom-event',
  email: '<p>Hello {{user.name}}, an event occurred.</p>',
  subject: 'Event Notification'
})
```

## Configuring Default User Subscriptions

Default subscriptions determine which users receive notifications based on their team roles. These are configured in the `collectionWatchConfig` MongoDB collection.

### Watch Config Structure

Each watch config document defines which roles receive notifications for a given collection type:

| Field | Type | Description |
|-------|------|-------------|
| `collection` | string | Collection type (e.g., `service`, `environment`, `project`) |
| `roles` | string[] | Team roles that receive default notifications |
| `watches` | array | Watch identifiers with channel and optional event filters |

Each watch identifier contains:

| Field | Type | Description |
|-------|------|-------------|
| `channel` | string | Notification channel name (e.g., `deployment`, `build`) |
| `events` | string[] | Optional list of specific events to subscribe to |

### Configuring Default Subscriptions

```javascript
// View existing watch configs
db.collectionWatchConfig.find()

// Add default subscriptions for a collection
db.collectionWatchConfig.insertOne({
  collection: 'service',
  roles: ['lead-developer', 'tester'],
  watches: [
    { channel: 'deployment', events: ['deploy-started', 'deploy-completed'] },
    { channel: 'build' }
  ]
})
```

When a communication event is queued for a `service` vertex, users with the `lead-developer` or `tester` roles on connected teams will receive notifications — unless they have configured explicit watch preferences that override the defaults.

### Action notification channels

An action may specify a service watch channel to notify its service's watchers
when the intention closes. The notification event is the overall intention
outcome. The `smoke-test` channel supports the `failure` event; users can opt in
on the relevant service or an administrator can configure default roles.
Existing explicit watches override defaults for the entire service, so users
with saved settings must update them to receive the new channel. Broker does
not validate the channel or require the service to exist when opening an
intention; notifications are delivered only when a matching watch and
service vertex can be resolved. Any client permitted by the existing action
authorization rules can specify a channel; there is no separate per-channel or
account allowlist.

Package-installation actions default to the `application-deployed` channel
when no custom channel is set. A custom `channel` overrides that default.
Notifications for the same service and channel are deduplicated: one
notification per intention, and explicitly requesting `application-deployed`
for the same service does not add a second notification.

A watch channel can set an optional `template` key to override the email and
subject templates used for its notifications. The `application-deployed`
channel uses the `intention-deployment-notification` template; channels
without a custom template use the default `intention-event-notification`
template. Both templates are loaded by `scripts/mongo-setup.sh` when the
database is bootstrapped.

For an existing database, run
`scripts/db/add-intention-channel-notifications.js` with `mongosh` connected to
the Broker database from the repository root. The script adds the smoke-test
watch option and the deployment notification template to the service
collection configuration without replacing existing configuration. Apply the
script and deploy the Broker API before clients send the new action field.
Ensure the notification worker and email delivery are configured. A
notification enqueue failure is logged and does not undo a closed intention;
this is not a guaranteed-delivery mechanism.

For an end-to-end local test with Mailpit, see
[Test intention notifications locally](./dev_local_intention_notifications.md).

## Email Setup

If the `NOTIFICATION_EMAIL_*` environment variables are set, the communication email service will attempt to send updates using SMTP.

See: [Environment Variables](/dev_env_vars.md)

## Default Fallback

If no communication service is available, events on collection objects that would have been sent to the user are output to standard out using the dummy service.
