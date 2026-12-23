import { randomUUID } from 'node:crypto';

// AppModule starts timers and the MQTT reconciler at boot. Never apply a developer's
// broker passwords, session keys or queue name to a disposable test database.
const id = randomUUID();
process.env.MQTT_ADMIN_PASSWORD = '';
process.env.MQTT_PASSWORD = '';
process.env.SESSION_QUEUE = 'oneul-test-' + id;
process.env.REDIS_NAMESPACE = 'test-' + id;
