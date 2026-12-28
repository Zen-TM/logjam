# Importing and exporting your data

You can bring in a spreadsheet of places or trips, or a GPX, KML, KMZ or GeoJSON file from a GPS, a website or a mate. Spreadsheets need Logjam Web. Map files and GeoPDFs can go straight into Logjam GPS.

## Add a GPX, KML or GeoJSON file

- **Logjam Web:** open **Places**, press **Add**, then **Import a file**. Or open **Ways**, press **Add**, then **Import GPX, KML or GeoJSON**.
- **Logjam GPS:** press the upload button (an arrow rising from a tray) at the top of **Places** (**Import a file** if you have no places yet), or go to **Saved**, press **Add**, then **Import a file**.
- From another Android app: share or open the file and pick Logjam.

A file with a single track is saved as it is, under **Imports** (in **Ways** on Logjam Web, **Saved** on Logjam GPS). If it has points or several tracks, you choose first:

- **Ways** (the lines): keep them as one, split them one per track, or leave them out.
- **Points**: make them **As separate Places**, keep them **On the Way**, or leave them out. They start as places if you imported from **Places**. On Logjam Web you can also put them **As points on a place** you pick: they go after the [points](places.md#points-on-a-place) it already has, and **Undo** on the message takes them off again.

Points that become places all get the one **Place type** you pick, and each point's description becomes the place's notes. Logjam checks them against your existing places of that type and asks about likely doubles. A GeoJSON file exported from Logjam also brings back other names, sources and matching attributes.

Files can be up to 20 MB and 500,000 points.

### GeoPDFs

Logjam GPS imports a GeoPDF the same way, up to 64 MB, and draws it on the map. See [Maps](maps.md) and [Offline](offline.md).

## Import places or trips from a CSV file

A CSV is a spreadsheet saved as plain text, up to 20 MB.

1. On Logjam Web, open **Places**, press **Add**, then **Import a file** (or **Trips**, **Add**, **Import from CSV**).
2. Drop in your file. You can add a place list and a trip list together, and the places go in first so the trips can match them.
3. Check how your columns were read, then press **Next**.
4. Answer any doubtful matches, then check the summary and press **Import**.

The dialog offers a template for the chosen place type and one for trips. Delete their example rows before importing.

**Places** need a name, latitude and longitude on every row. Coordinates can be decimal degrees or degrees, minutes and seconds, in one column or two. All the places in a file get one **Place type**, so import each type separately. Columns named after that type's attributes fill them in.

Each row becomes one trip. **Trips** need a place name and a date. Check the **Date format** against a row you know, because 02/03/2020 could be February or March. Put several trip types in one cell with semicolons. Columns with nowhere else to go can be added to the notes.

A row with a missing name, or an unreadable position or date, is skipped and listed in the summary. A bad value in a number field just leaves that field empty.

## How matching works

A place in your CSV merges into one you have, without asking, when the names match and they're within 2 km, or the name has a small typo and they're within 250 m. Names ignore capitals, punctuation and words like Creek or Canyon, so "Example Creek" matches "Example Canyon". "North" and "South", or "One" and "Two", are always different places.

Close but uncertain ones go to **Review matches**, where you link to one of your places or create a new one. Trips whose place name isn't an exact match go there too, and can be imported with **No place** or discarded.

Importing the same file twice doesn't double it up.

## What a merge changes

A merge never changes your place's name or position, or clears a value with an empty cell. It adds other names and sources and fills your empty fields. Where both have a value, yours stays unless you switch it under **Merge settings** before importing.

## Undo an import

**Undo this import** is on the result screen of a CSV import or places from a map file. Once you close it, it's gone. It deletes what the import created. For 24 hours it also restores what the import changed, except fields you've edited since. On Logjam GPS, press **Undo** on the message that appears after importing places.

## Import from RopeWiki

On Logjam Web, **Places**, **Add**, **Import from RopeWiki** adds the public canyon list for your region. It won't overwrite anything you've edited, and it sets likely doubles aside for you to review.

Using Logjam GPS without an account? Press **Import from RopeWiki** at the top of **Places** (the cloud button once you have places). You need a connection for the import, and the canyons are then saved on your phone. If you're signed in, import them on Logjam Web and they sync to your phone.

## Download your data

On Logjam Web, open **Account** and press **Download my data**. You get a JSON file with your places, trips, routes, shares and more, including the recording positions Logjam rejected as inaccurate. Other people appear by username only.

Photos and videos aren't included, so this isn't a full backup. To get a single place, route or track as a file, see [Exports](exports.md#export-a-place-route-or-track). The [privacy policy](/privacy.html) covers what Logjam keeps.
