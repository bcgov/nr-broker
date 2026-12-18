/* eslint-disable no-undef */
// Run from the repository root with mongosh connected to the Broker database.
// Adds the smoke-test watch channel and the deployment notification template
// to an existing database. Channels may set a custom notification template;
// channels without one use the default intention-event-notification template.

const fs = require('fs');

const serviceConfig = db.collectionConfig.findOne({ collection: 'service' });
if (!serviceConfig) {
  throw new Error('Service collection configuration not found');
}

const smokeTestWatch = {
  channel: 'smoke-test',
  title: 'Smoke test',
  description: 'Smoke-test notifications for this service.',
  events: [{
    event: 'failure',
    title: 'Failure',
    description: 'The smoke test failed and needs attention.',
  }],
};

db.collectionConfig.updateOne(
  { collection: 'service', 'watches.channel': { $ne: smokeTestWatch.channel } },
  { $push: { watches: smokeTestWatch } },
);

db.collectionConfig.updateOne(
  { collection: 'service', watches: { $elemMatch: { channel: 'application-deployed', template: { $exists: false } } } },
  { $set: { 'watches.$.template': 'intention-deployment-notification' } },
);

db.communicationTemplate.updateOne(
  { key: 'intention-deployment-notification' },
  { $setOnInsert: {
    key: 'intention-deployment-notification',
    email: fs.readFileSync('scripts/db/templates/intention-deployment-notification-email.ejs', 'utf8'),
    subject: fs.readFileSync('scripts/db/templates/intention-deployment-notification-subject.ejs', 'utf8'),
  } },
  { upsert: true },
);

// Replace the stored default template with the repository version.
db.communicationTemplate.updateOne(
  { key: 'intention-event-notification' },
  { $set: {
    email: fs.readFileSync('scripts/db/templates/intention-event-notification-email.ejs', 'utf8'),
    subject: fs.readFileSync('scripts/db/templates/intention-event-notification-subject.ejs', 'utf8'),
  } },
  { upsert: true },
);
