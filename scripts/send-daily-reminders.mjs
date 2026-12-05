
import admin from 'firebase-admin';

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if (!raw) throw new Error('Missing Firebase credentials');

admin.initializeApp({
  credential: admin.credential.cert(JSON.parse(raw))
});

const db = admin.firestore();
const messaging = admin.messaging();
const TIMEZONE = 'America/New_York';

function easternDate() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const p = Object.fromEntries(
    parts.map(x => [x.type, x.value])
  );

  return `${p.year}-${p.month}-${p.day}`;
}

function occursToday(event, today) {
  if (!event.date || event.date > today) return false;

  const start = new Date(event.date + 'T00:00:00Z');
  const current = new Date(today + 'T00:00:00Z');

  if (isNaN(start) || isNaN(current)) return false;

  const days = Math.round(
    (current - start) / 86400000
  );

  switch (event.repeat || 'none') {
    case 'daily':
      return true;
    case 'weekly':
      return days % 7 === 0;
    case 'biweekly':
      return days % 14 === 0;
    case 'monthly':
      return current.getUTCDate() ===
        start.getUTCDate();
    case 'yearly':
      return current.getUTCMonth() ===
        start.getUTCMonth() &&
        current.getUTCDate() ===
        start.getUTCDate();
    default:
      return event.date === today;
  }
}

function isCalendarEvent(event, today) {
  return (
    event.name &&
    event.reminder !== 'none' &&
    event.scheduleType !== 'work' &&
    event.scheduleType !== 'wife' &&
    occursToday(event, today)
  );
}

async function getEvents(path, today) {
  const snapshot = await db.collection(path).get();

  return snapshot.docs
    .map(doc => doc.data())
    .filter(event => isCalendarEvent(event, today));
}

function describeEvent(event) {
  return (event.time ? event.time + ' ' : '') +
    event.name;
}

async function sendForUser(uid, tokens, today) {
  const privateEvents = await getEvents(
    `users/${uid}/events`, today
  );

  const settings = await db.doc(
    `users/${uid}/profile/settings`
  ).get();

  const familyId = settings.data()?.familyId;

  let sharedEvents = [];

  if (familyId) {
    const member = await db.doc(
      `families/${familyId}/members/${uid}`
    ).get();

    if (member.exists) {
      sharedEvents = await getEvents(
        `families/${familyId}/events`, today
      );
    }
  }

  const events = [...privateEvents, ...sharedEvents];

  if (!events.length) {
    console.log(`No events today for ${uid}`);
    return;
  }

  events.sort((a, b) =>
    (a.time || '').localeCompare(b.time || '')
  );

  const body = events
    .map(describeEvent)
    .join(' • ')
    .slice(0, 700);

  const tokenList = [...new Set(tokens)];

  if (!tokenList.length) return;

  // Claim today's reminder before sending, so
  // overlapping workflow runs do not send duplicates.
  const claimRef = db.doc(
    `users/${uid}/reminderDelivery/${today}`
  );

  try {
    await claimRef.create({
      date: today,
      status: 'sending',
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (error) {
    if (error.code === 6 ||
        error.code === 'already-exists') {
      console.log(`Already processed ${uid} ${today}`);
      return;
    }
    throw error;
  }

  let successCount = 0;

  try {
    for (let i = 0; i < tokenList.length; i += 500) {
      const batch = tokenList.slice(i, i + 500);

      const result = await messaging.sendEachForMulticast({
        tokens: batch,
        data: {
          title: "Family Calendar — Today's Events",
          body,
          tag: `family-calendar-daily-${today}`
        },
        webpush: {
          headers: {
            TTL: '3600',
            Urgency: 'normal'
          }
        }
      });

      successCount += result.successCount;

      result.responses.forEach((response, index) => {
        if (!response.success) {
          console.error(
            `Push failed for ${uid}, token ${i + index}:`,
            response.error?.code
          );
        }
      });
    }

    await claimRef.update({
      status: successCount > 0 ? 'sent' : 'failed',
      successfulTokens: successCount,
      completedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    console.log(
      `Sent ${successCount} notifications for ${uid}`
    );
  } catch (error) {
    await claimRef.update({
      status: 'failed',
      error: String(error.message).slice(0, 300)
    });
    throw error;
  }
}

async function main() {
  const today = easternDate();
  console.log(`Family Calendar reminders: ${today}`);

  const snapshot = await db
    .collectionGroup('pushTokens')
    .get();

  const users = new Map();

  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (!data.enabled || !data.token) continue;

    const uid = doc.ref.parent.parent?.id;
    if (!uid) continue;

    if (!users.has(uid)) users.set(uid, []);
    users.get(uid).push(data.token);
  }

  let failures = 0;

  for (const [uid, tokens] of users) {
    try {
      await sendForUser(uid, tokens, today);
    } catch (error) {
      failures++;
      console.error(`Reminder failed for ${uid}:`, error);
    }
  }

  if (failures) {
    throw new Error(`${failures} user reminder jobs failed`);
  }

  console.log('Daily reminder processing completed.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
