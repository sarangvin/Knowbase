# Listening to a note

1. **Trigger.** Somebody, signed in or not, presses Listen: beside Description
   in their own collection, under the title in a library collection.
2. **Steps.**
   - `src/features/reader/ListenButton.tsx` knows from `GET /api/voice?path=`
     whether there is a recording. If so it plays.
   - If not, `POST /api/voice {path, next}` queues this note and the one after
     it (`backend/src/voice/voiceovers.ts`), and the button checks every 20
     seconds while the page is open. Playing a recorded note also queues the
     next one if it has none.
   - `backend/src/voice/worker.ts` runs on the owner's laptop. It polls
     `GET /api/voice/queue`, which Vercel answers from its cache until a press
     clears it, and opens the database only when the answer changes. Notes
     somebody pressed play on go before ones only lined up.
   - Each paragraph is spoken by the "Sarang (take 2)" voice in Voicebox,
     transcribed and compared with its text (`check.py`), and recorded again
     if it does not match. Then one `.m4a`, to Vercel Blob.
3. **Writes.** `voiceovers`, one row per library note: the text read, the
   status, the address. The audio is in Blob under `voice/`. `voice_log`
   (`backend/src/voice/log.ts`): who played what and how far they got, and who
   asked for a recording. Shown in the admin Listening tab, kept 90 days.
4. **Limits** (`voiceovers.ts`, `worker.ts`). Twenty recordings queued per
   reader in 24 hours, forty waiting at once, 900 MB stored in all: going over
   Vercel's free 1 GB blocks every recording for thirty days.
5. **Invariants.**
   - Only library notes, and only the library's text. Anything else would let a
     reader have their own words spoken in the owner's voice.
   - The text is kept with the recording. A note that has been rewritten counts
     as having none.
   - Nothing on Vercel makes audio or waits for it.
6. **Known gaps.** Nothing is recorded while the laptop is asleep or shut; the
   queue waits. A note that never reached the library has no Listen button.

Setting it up on a laptop: `npx vercel env pull .env.vercel`, then
`scripts/voice-worker.sh install`. Log: `~/Library/Logs/rabbithole-voiceover.log`.
