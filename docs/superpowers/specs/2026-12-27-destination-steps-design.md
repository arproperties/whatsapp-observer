# New destination screen in steps: design

**Why:** Francis finds the "Send to apps → New destination" form ugly. It is one long wall of technical fields shown all at once.

**Approaches:** A) three short steps with Next/Back; B) one clean page with the technical fields under "Advanced". Francis picked **A**.

**Design (page only, `public/home.html`; no server change):**
- A step bar on top: **1 Connect · 2 What to send · 3 Files**. The current step is lit; done steps can be clicked to go back.
- **Step 1, Connect:** Name, Endpoint (method box beside it), Key, On/Off switch.
- **Step 2, What to send:** Which groups feed it, Sample JSON, Instructions for the AI.
- **Step 3, Files:** the three file choices; the files address and field name show only when "After the record is made" is picked; "More" stays closed.
- **Buttons:** Back and Next at the bottom. Next checks the step's required boxes first (Name and Endpoint on step 1, Sample JSON on step 2). Step 3 shows Save, Check connection, Preview, and Delete (Delete only when editing).
- **Editing an existing destination:** opens on step 1, all steps clickable, Save shown on every step.
- Same fields, same ids, same saving: only the layout changes.

**Left to the builder:** exact spacing and the look of the step bar, matched to the page's existing purple style.
