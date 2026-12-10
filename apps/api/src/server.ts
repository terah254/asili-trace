import { startAnchoringWorker } from './anchoring.js';
import { startAnomalyWorker } from './anomaly.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { startPaymentVerificationWorker } from './mpesa.js';
import { Privacy } from './privacy.js';
import { startSmsWorker } from './sms.js';

const config = loadConfig(process.env);
const db = createDb(config.DATABASE_URL);
const app = await buildApp(config, db);
const stopSms = startSmsWorker(db, new Privacy(config), config, app.log);
const stopAnchoring = startAnchoringWorker(db, config, app.log);
const stopAnomaly = startAnomalyWorker(db, config, app.log);
const stopPayments = startPaymentVerificationWorker(db, config, app.log);
app.addHook('onClose', async () => {
  stopSms();
  stopAnchoring();
  stopAnomaly();
  stopPayments();
  await db.$disconnect();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error(error, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}

try {
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
} catch (error) {
  app.log.error(error, 'failed to start');
  process.exit(1);
}
