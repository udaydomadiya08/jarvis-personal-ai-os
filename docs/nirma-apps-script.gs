/**
 * Paste into script.google.com under ONLY your two allowed accounts:
 *   1) 22bcm062@nirmauni.ac.in
 *   2) udaydomadiya08@gmail.com
 * Set a Time-driven trigger (every 15 minutes) for checkNirmaEmailsForJarvis().
 * Runs 24/7 in Google Cloud — never opens Gmail tabs on your laptop!
 */
const JARVIS_WORKER_URL = "https://YOUR-WORKER.workers.dev/nirma-email";
const JARVIS_SECRET = "PASTE_YOUR_WEBHOOK_SECRET_HERE";

function checkNirmaEmailsForJarvis() {
  const props = PropertiesService.getScriptProperties();
  const seen = JSON.parse(props.getProperty("SEEN_IDS") || "[]");
  const seenSet = new Set(seen);

  const threads = GmailApp.search("newer_than:1d", 0, 10);
  const nextSeen = [...seen];

  for (const thread of threads) {
    const msg = thread.getMessages().pop();
    if (!msg) continue;
    const id = msg.getId();
    if (seenSet.has(id)) continue;

    const acctEmail = Session.getActiveUser().getEmail() || "unknown";
    UrlFetchApp.fetch(JARVIS_WORKER_URL, {
      method: "post",
      contentType: "application/json",
      headers: { "x-nirma-secret": JARVIS_SECRET },
      payload: JSON.stringify({
        account: acctEmail,
        sender: msg.getFrom(),
        subject: msg.getSubject(),
        snippet: (msg.getPlainBody() || "").slice(0, 900),
        date: msg.getDate().toISOString(),
      }),
      muteHttpExceptions: true,
    });

    seenSet.add(id);
    nextSeen.push(id);
  }

  props.setProperty("SEEN_IDS", JSON.stringify(nextSeen.slice(-100)));
}
