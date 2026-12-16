/* eslint-disable no-undef */
// Run from the repository root with mongosh connected to the Broker database.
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

db.communicationTemplate.updateOne(
  { key: 'intention-channel-notification' },
  { $setOnInsert: {
    key: 'intention-channel-notification',
    email: fs.readFileSync('scripts/db/templates/intention-channel-notification-email.ejs', 'utf8'),
    subject: fs.readFileSync('scripts/db/templates/intention-channel-notification-subject.ejs', 'utf8'),
  } },
  { upsert: true },
);

db.communicationTemplate.updateOne(
  { key: 'intention-channel-notification', email: { $type: 'string' } },
  [{
    $set: {
      email: {
        $replaceAll: {
          input: {
            $replaceAll: {
              input: '$email',
              find: '<% if (triggerId) { %>',
              replacement: "<% if (typeof triggerId !== 'undefined' && triggerId) { %>",
            },
          },
          find: '<% if (eventUrl) { %>',
          replacement: "<% if (typeof eventUrl !== 'undefined' && eventUrl) { %>",
        },
      },
    },
  }],
);
