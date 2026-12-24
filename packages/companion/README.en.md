# Companion

[Chinese](README.md) · English

`@clowder-ai/companion` is the desktop voice body for a Clowder AI companion: a small
always-on-top desktop window (`renderer/index.html`) through which you talk, think, and
find your shared history together. It ships as a Manager-installable builtin plugin
(`runtime.transport: builtin`) and contributes a single `desktop-window` surface named
`companion`.

## Authority boundary

The Host owns installation, caller context, configuration and secrets, window/admission policy,
and lifecycle supervision. The package declares a window surface and ships only
renderer assets; it never mints handles and never reads ambient Host state.

## Surface interaction

There is one cat on the desktop: the living Xianxian, who walks, loafs and sleeps by himself
and is not dragged about. Click him for his card (voice, listen only, chat, to-do,
happening now, settings, hiding); during a call the first click unfolds the call controls and captions
and the next one opens the card. Right-click offers him a toy, and the last row there is
the card too. Escape folds a panel without ending the conversation or clearing its draft.

Voice requires an explicit **Voice chat** click. An active microphone badge remains
visible and ends the call in one click. Screen sharing has its own explicit
picker and termination badge. There is no microphone action on a double-click,
page load or body tap.

When a compatible Host advertises receive-only audio, **Listen only** opens the same
conversation with playback but never requests or toggles a microphone. Older
Hosts omit that capability, so the control stays hidden and ordinary voice keeps
the exact legacy connect request. Text remains available independently.

Typing works with voice off. The Host uses the existing owner conversation,
configured duty cat, ordinary message routing and idempotency. The small history
view reads a bounded recent subset; **Full conversation** opens the canonical conversation.
No second transcript database, credentials or selectable Host identity live here.
The to-do panel is the Host's own mailbox, the same one as on the web, so a card can be
edited and decided there. Happening now is the Host's own home: who is at work in every
project, background and scheduled work, and recent works. The Host draws both; the package
reads only the counts.
When the Host supplies a valid per-message identity snapshot, each history row
keeps its real author while separately showing the partner, Live carrier and
deep cat saved with that message. Legacy rows omit this context instead of
borrowing today's selected companion.

The Host owns installation, caller context, credentials and lifecycle; saving configuration preserves enable intent. The language link opens a separate document and does not imply automatic language selection.

## Compatibility and durable input

The desktop surface requires Host bridge 1.8.0 (plugin contract 0.3.3-candidate.3); an older Host refuses the whole package before installation. The Host controls placement, transparent hit areas, media admission and capture. The plugin receives no raw streams or provider credentials. Hiding releases media; the ordinary Chat entry restores the cat.

Drafts are Host-owned and durable. An unknown send result is read back, never automatically resent. An explicit retry retains the original identity, content and route. A changed canonical conversation invalidates old unconfirmed text rather than replaying it into the new scope. History loading, response phase and body completeness remain separate.

Bridge 1.7 adds desk deliveries: the Host can hand things a cat prepared to the desk cat, one at a time or as a bundle when you come back. The window receives only titles, one sentence, the source conversation title and opaque references; thumbnails and the delivering cat's avatar arrive as inline image bytes from the Host. Opening, adding, ignoring and countdown expiry are settled by the Host. The countdown follows reply letters: pointing, focus or scrolling pauses it and clicking the ring keeps the bubble. A brief "Saved to the conversation" tag appears only when the Host confirms it kept the delivery.

Bridge 1.8 adds the living body (livingBody). The package carries `renderer/body.html`; the Host opens it in a transparent window over the primary work area and the cat lives along its bottom edge. Menus, chat, calls, decisions and desk deliveries stay in the existing window, and there is only ever one cat on screen. While he is not there (just opened, or his window would not open) the panel waits 8 seconds in his place and then draws one still of him: clicking it opens the card as usual, with one more row, `重新叫他出来` (call him again), which asks the Host to open him once more; the still goes away as soon as he is on the desktop. The four looks that could be chosen before (xianxian-codex, yanyan-codex, ragdoll-v1, yarn-ball) are gone from 0.1.0-alpha.50, and any stored look reads as the living cat; their art stays in the repository under `archive/looks-before-the-living-cat/` and is not packed. The body page may send only body and scene commands: its clickable region (sent when it changes, plus a 500 ms renewal that does not depend on repainting; without it the desktop is clickable again after 1.5 s), the rect of the cat's body, a context click for the ordinary menu (the Host answers with a view-open event to the panel window, which opens its own menu beside the cat; when the Host allows toys, the menu has a row of toys with a draft sheet, a paper plane, a paper ball and a box: click one, the menu folds away and the Host hands it to the cat), and reading and reporting its scene. The Host saves the scene without expiry. If the archive cannot be read, the cat keeps playing but writes nothing and reads again after 1 s, backing off to 30 s. The body runs the card's sprite engine (the paper-ball card, v30): the paper ball, climbing to the ceiling, his draft, grooming, daydreams, petting, the beret, sniffing, the fast hand and hiding in a cardboard box. A press on empty space stays your desktop's click; only a press on the paper ball picks it up, and a press on the cardboard box lets you slide it along the floor (not while he is in it or on his way in). When the Host's body-area lists `box` in `sceneFields` (bridge 1.9), the box's place is saved with the scene; an older Host does not store it, and on reopening the box is back by the left wall. He stands about 150 px tall until the Host's body-area event names a height derived from the size setting (`standHeight`, 60–480 px), and never grows past what keeps his click region inside the Host's bound. The autonomous-activity setting stays with the Host, where the body page cannot read it: the Host sends a body-preferences event (`behaviorEnabled`) when the body opens and whenever the setting changes. Off, he starts nothing by himself (no draft, groom, daydream or hiding, no fetching the ball on his own, no wandering) and keeps to his sitting, loafing and sleeping poses, while still answering petting, the beret, a sniff, the fast hand and a thrown ball; whatever he is in the middle of plays to its end. Until the Host has sent one he lives as if it is on. Its 0.6× atlases ship in the package (about 112 MB decoded; the climbing atlas loads only once the ball sticks to the ceiling); it repaints only when the picture changes, and its clock stops while the window is hidden. Closed and reopened, he is put straight back as he was: his pose and place, the ball, his draft, an askew beret, a draft or a groom he had not finished (with the beret askew he puts it straight first, then goes on from the saved frame). Offline time is neither replayed nor counted.

When the duty cat changes, a successful scene read restores only that cat's archive. A missing archive starts a fresh scene; an older archive without a box position uses the default position on the current floor. On the first opening, interactions accepted while waiting for an empty archive are kept. A failed read still writes nothing. Cancelling a drag (including losing pointer capture or hiding the body page) returns the box to its pre-drag position; a normal release commits the move. After another pointer takes over, the old pointer's late release or cancellation cannot end the new drag.

Bridge 1.9 adds the settings-invalidated event: when you change the companion in the Cat Café web settings (its size, for example), the Host only tells the window that its settings changed, with no values; the window reads them again (settings.read) and applies the values only, at once. An open settings panel stays open on the same page, a closed one stays closed; a save notice on screen stays exactly as it was (unconfirmed included), and the read is neither a save nor anything to do with a call. If the read fails nothing on screen changes and the window keeps the change pending: it reads again by itself after 1, 2, 4, 8, 16 and then every 30 seconds until a read succeeds or the window closes (a reopen or Reread in between also reads at once). A value you are editing in the panel is never overwritten by a refresh, and dragging the size slider saves only when you let go.

Application assistance is off by default. Settling a prompt opens the ordinary menu without granting screen or call authority. The to-do count and the working line beside the cat follow current Host facts.
