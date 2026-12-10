# Pictures in notes

1. **Trigger.** Anybody keeps a topic note open for a second and a half, and
   that note has never been looked at. The text is already on screen; the
   picture appears in it later, or on a later visit. Once that note has its
   answer, the same is asked for the note that comes next, so its picture is
   there by the time they reach it. Looking ahead spends the same allowance.
2. **Steps.**
   - Signed in: `src/features/reader/useNotePicture.ts` posts
     `/api/notes/image`, then re-reads that one note. Visitors:
     `LibraryPreview.tsx` posts `/api/vaults/library/image`. Both keep the line
     being read where it was.
   - `backend/src/notes/picture.ts` decides. If the library's copy already has
     an answer it is copied, free. Otherwise it takes one search from the
     reader's allowance and looks.
   - `backend/src/notes/image.ts` looks: one call says whether there is
     something to see and what to search for (`note-image-wish` in usage);
     Wikipedia and Wikimedia Commons are searched for freely licensed files; a
     second call looks at them and picks one or none (`note-image`).
3. **Writes.** Into the library's note and the reader's own: a markdown image
   whose title is `caption | author | licence | WxH`, under the paragraph it
   illustrates, and `image_checked: <day> found|nothing-to-see|no-candidates|none-fit`
   in the frontmatter. One `image_searches` row per search, for the limits.
4. **Limits** (`plans.ts`). Visitors and free accounts: five searches to start,
   then two in any 24 hours, and `FREE_IMAGES_PER_DAY` between all of them.
   Pro and Max: a number a day. A stored answer is never counted.
5. **Invariants.**
   - A note is looked at once, for everyone. A model or Wikimedia failure
     writes nothing, so a later visit tries again.
   - The search runs on the library's text when there is one, so nothing a
     reader typed reaches a caption other people see.
   - Loading or creating a note never waits on a picture.
   - The credit and licence stay with the picture: the licences require it.
   - Note text shown to a model goes through `withoutImages`.
6. **Known gaps.** A visitor is an address, so people behind one network share
   an allowance.
