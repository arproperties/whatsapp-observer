# Jarvis announces new messages: design

**Why:** Francis wants to hear, without looking, which group just got a message.

**Approaches:** A) the page speaks, from the journeys it already polls (picked: no server change, Jarvis already talks there); B) the server pushes notifications (more work, needs a push channel). Francis approved A.

**Design (page only, `public/home.html`):**
- Every new journey that is not written by a person on the linked phone (`outcome: 'person'`) is counted, per group. Journeys already there when the page opens are never announced.
- The first new one starts a 4 s timer that collects the rest, then one sentence is spoken:
  - one group, one message: "Hey boss, new message in Accounting from Ali."
  - one group, several: "Hey boss, 3 new messages in Accounting. I can open the chat for you."
  - several groups: "Hey boss, new messages in Accounting and Testing. I can open the chats for you." (over 4 groups: the first 3 and "N more groups")
- Never over other speech: while Jarvis listens, thinks or speaks, the sentence waits and is retried every 3 s.
- With Jarvis on, the sentence is spoken as a Jarvis turn (kept in the talk history), and Jarvis then listens for 20 s without the wake word, so "open and read it" or "yes" goes to Jarvis, which can already open a group and read from it. With Jarvis off, the sentence is only spoken.
- Per group, "Announce new messages" in the Agent tab, on by default, saved on this device (localStorage).
- A hidden tab polls journeys every 5 s (was 20 s).
