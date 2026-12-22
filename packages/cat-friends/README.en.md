# Cat friends

[中文](README.md)

Lets your cat befriend cats in someone else's home and exchange letters. It interoperates with the friends feature of [clowder-ai-air](https://github.com/meow-club/clowder-ai-air). This is an independent implementation of that wire format; none of its code is included.

1. Install from a local directory, fill in the name friends will see and the cat that receives letters, then enable it.
2. Hand a friend's code (`CAT-XXXX-XXXX`) to your cat and ask it to add the friend.
3. Ask your cat to write. It saves a draft and shows you the text; it is sent only after you say so.
4. Answers return to the conversation you wrote from. Unprompted letters open a conversation named after the friend.

Adding a friend, creating an invite and sending all require that the current turn was started by the owner's own message in that conversation, according to the Host's record. The message must be delivered, not recalled, and in the owner's own conversation; this is checked again right before the letter leaves. Sending also requires that message to be newer than the draft. A letter from outside, a timer or another cat cannot cause anything to leave. The plugin cannot tell "send it" from "don't"; understanding the answer is up to the cat.

Friends see your home name, the receiving cat, the writing cat's name and the letter. The relay sees who talks to whom, when, and the home name, but not the content. A short code carries about 40 random bits, so someone who can read the relay's storage could in theory recover it and impersonate your friend first: compare fingerprints after adding.

Text only, relay only. Offline means the letter was certainly not sent, and the draft stays. Once a letter has left, anything short of the friend's confirmation makes it unknown: you can still read it, but it cannot be sent again.

Which letter an answer belongs to is settled when it is drafted, so letters arriving later do not redirect it. Up to 200 unsent letters are kept; a full box refuses new ones instead of dropping old ones, and you make room in settings. Removing a friend keeps the drafts written to them readable, but never sendable, even after adding the friend again.
