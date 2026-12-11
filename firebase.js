const admin = require('firebase-admin');
const path = require('path');

const servicePath = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccount.json');
const serviceAccount = require(servicePath);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: process.env.FIREBASE_DATABASE_URL
});

const db = admin.database();
const ref = (p) => db.ref(p);
module.exports = { admin, db, ref };
