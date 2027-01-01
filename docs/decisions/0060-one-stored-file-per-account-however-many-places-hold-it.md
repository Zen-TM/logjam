# 0060. An account stores a photo or video once, however many places hold it

- **Date:** 2027-01-01
- **Status:** Accepted
- **Supersedes:** —

## Context

A canyoner adds the same photo to a trip and to each canyon it visited, by
picking it again from the phone's gallery. Every pick uploaded the file again
and charged it to the account's storage again. Videos, up to 500 MB each, cost
the most.

## Decision

- **A `Media` row points at a stored file, and several rows of one account can
  point at the same one.** They carry the same `s3KeyDisplay` and
  `s3KeyThumbnail`. The quota is charged once, when the file is stored.
  `attachStoredFile` in `api/src/routes/media.ts` adds the second row. Guard:
  `api/src/__tests__/sharedPhotos.test.ts` ("adds $mediaType to a second place,
  uncharged").
- **The match is by SHA-256** of the bytes that upload, a photo's after
  `stripPhotoMetadata` (`shared/src/contentHash.ts`). A client sends it to
  `POST /media/presign`, which answers with the finished item when the account
  already stores the file. The hash kept is the one S3 reports for the stored
  file, never the client's word alone, and `api/src/lib/copyPlaceMedia.ts` keeps
  it on a copied place's files. Tracks are not matched. Logjam Web hashes in
  `frontend/src/placeUtils.ts`, Logjam GPS in `mobile/src/sync/mediaUpload.ts`.
  Guards: `frontend/src/placeUtils.photoMetadata.test.ts` and
  `mobile/src/sync/mediaUpload.test.ts` for what each sends. No test holds that
  the kept hash is S3's or that tracks are left out.
- **Only ever within one account.** A match across accounts would tell one
  person what another has stored. Guard:
  `api/src/__tests__/sharedPhotos.test.ts` ("never matches another account's
  photo").
- **The file and its charge go with the last row.** An account's rows are
  deleted through `api/src/lib/deleteMedia.ts`, under a lock on the account so
  that an add and a delete take turns. Guards:
  `api/src/lib/deleteMedia.unit.test.ts` for where rows are deleted,
  `api/src/__tests__/sharedPhotos.test.ts` for the races.
- **The API is never rolled back to a release without
  `api/src/lib/deleteMedia.ts`.** That code takes a file away with any one of
  its rows, so deleting a photo from a trip would break it on its canyon. No
  test holds this; `docs/operations/rollback.md` says it where a rollback
  starts.

## Consequences

- **Positive:** people keep picking from their gallery, as they do now, with
  nothing new to learn. A repeat costs no upload and no storage.
- **Negative:** every path that deletes media has to account for rows sharing a
  file, and there is a floor on how far the API can be rolled back. A stored
  file's key carries the id of the row it was first added as, which may be gone.
  Logjam Web gains a dependency, `@noble/hashes`, because a browser's own
  hashing takes the whole file in memory.
- **Neutral:** only identical bytes match. An edited or re-encoded copy is
  another file, and so is anything stored before the hash was kept. Saving a
  copy of a place, and what a plan holds, are stored and charged separately.
  Changing
  what `stripPhotoMetadata` removes, or stripping videos too, changes the
  hashes: files added before then no longer match.

## Alternatives considered

- **An "Add to place" button on a trip's photo**, with no hashing. Rejected by
  the maintainer: people re-pick from the gallery without knowing what is
  already uploaded, so the repeats would go on, and it is one more thing in the
  interface to maintain.
