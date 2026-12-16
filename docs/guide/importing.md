# Importing and exporting your data

This page covers bringing places and trips into Logjam from a CSV file, adding GPX, KML and GeoJSON files, how Logjam matches and merges with the places you already have, undoing an import, and downloading your data.

Importing from a spreadsheet is a Logjam Web feature, because the file is usually on a computer. Logjam GPS reads GPX and similar map files from the phone (see [Add a GPX, KML or GeoJSON file](#add-a-gpx-kml-or-geojson-file)).

## Import places or trips from a CSV file

A CSV file is a spreadsheet saved as plain text. You can import a list of places, a list of trips, or both at once.

1. On Logjam Web, open **Places** and choose **Add**, then **Import from CSV**. You can also do this from **Trips**: choose **Add**, then **Import from CSV**.
2. Drop the file onto the dialog, or click to browse. You can add a place list and a trip list together.
3. Check how Logjam has read your columns (see below), then choose **Next**.
4. If Logjam isn't sure about some matches, choose what to do with each on **Review matches**, then choose **Next**.
5. Read the summary on **Confirm import**, then choose **Import**.
6. When it finishes, choose **Done**.

If you drop a place list and a trip list together, Logjam imports the places first ("1 of 2") and then the trips ("2 of 2"). That way your trips can match the places you just brought in.

The file can be up to 20 MB.

### Start from a template

The dialog has template files to start from, so your headings are right the first time.

- **Trips template** downloads a small trips file with the columns `name`, `date`, `type`, `notes` and `Party`.
- **{type} template**, named after the place type you've chosen (for example "Canyon template"), is a places file with that type's own columns.

Both contain made-up example rows. Delete them before you import.

### Place lists

A place list needs a name, a latitude and a longitude for every row. Notes and other names are optional.

- **Place type.** Every place in a file gets the one type you choose under **Place type**. If the file has a `placeType` column, the dialog starts on that type. If the file names more than one type, they all import as the type you picked, so import one type per file.
- **Coordinates.** Latitude and longitude can be decimal degrees (-33.7). Degrees, minutes and seconds with N, S, E or W also work. A single column holding both, such as "-33.7, 150.3", is split into two.
- **Attributes.** A column whose heading matches one of the type's attributes goes into that attribute. A CSV file exported from Logjam Web uses headings Logjam recognises, so it can be imported again without remapping.
- **Other names.** Separate them with semicolons or commas.

Under **Place columns**, each of your file's columns has a drop-down for what it is. Logjam guesses from the heading. Change any guess that is wrong, or choose **Discard column** to leave a column out. Ignored columns are listed so you can see what was left behind.

### Trip lists

A trip list needs a place name and a date for every row.

- **Matching a place.** Logjam looks the place name up among your places and their other names. A name that matches exactly one of your places is linked automatically. A name that is only close, matches several places, or matches none goes to **Review matches**.
- **Dates.** Dates like 02/03/2020 can be read day-first or month-first. Logjam picks a reading from your file and shows it under **Date format**. Check it against a row you know. The formats it reads are 2023-06-15, 15/06/2023, 06/15/2023 (month first), 15-06-2023, 15/06/23 and 15-06-23.
- **Trip types.** A `type` column holds the trip's types. Put several in one cell, separated by semicolons: "bushwalking; packrafting".
- **Notes.** A notes column becomes the trip's notes. For a column such as `Party` that has no field of its own, choose **Add to notes**. Its value is added to the notes as "Party: Alice & Bob".
- **Attributes.** A column that matches one of your trip attributes goes into it. A column that matches none can be ignored, or imported as a new attribute: choose **Import as a new attribute…**, then name it and pick its type.

### Rows that can't be read

A row is skipped, never guessed at, when its name is missing, or its latitude, longitude or date can't be read. The summary lists each one by its line in your file, such as "Row 4: latitude "x" couldn't be read — skipped".

A value that can't be read in a number field, such as "abc" in a grade, doesn't skip the row. The cell is left empty, and the summary lists it under **Left empty**.

## How matching works

When a place in your file looks like one you already have, Logjam decides between merging into it and creating a new place. It uses the name first and the position second.

**Names.** Two names count as the same when they match after Logjam ignores:

- capital letters, apostrophes, spaces and hyphens
- words such as Creek, Canyon, Gorge, River, Falls and Tunnel
- small spelling slips, such as "Exmaple Creek" for "Example Creek"
- the order of position words, so "Upper Example" and "Example (Upper)" match
- numbers written as words, so "Example Two" and "Example 2" match

Your other names for a place count too.

Two things never match. A different position word, such as "Example Creek North" and "Example Creek South", is a different place. So is a different number, such as "Example One" and "Example Two".

Because Creek and Canyon are ignored, "Example Creek" and "Example Canyon" read as the same name. The position then decides.

**Position.** Logjam then looks at how far apart the two places are:

| What Logjam finds | What happens |
| --- | --- |
| Same name, within 2 km, and no other place fits equally well | Merged without asking |
| A spelling slip, within 250 m | Merged without asking |
| A close name but too far away, or two places that fit equally well | Shown under **Review matches** |
| No place with a similar name | Created as a new place |

On **Review matches**, each row shows up to three of your places. Each has a **Link to** option with its distance, and the likeliest is marked **best guess**. Choose one of them to merge, or choose **Create as new place**.

The merge is chosen for you only when the place is within 500 m. Otherwise the row starts on **Create as new place**. A merge folds a different place into another, so Logjam won't assume it from a name alone.

For trips, the review step also offers **No place** (import the trip without linking a place) and **Discard** (leave the row out). To make a new place from a trip row, choose **Create as new place**, then give it a name and coordinates. **Pick on map** fills them in from the map. **Accept all guesses**, **Set all remaining to No place** and **Discard all remaining** answer a long list in one go.

Importing the same file again doesn't create duplicates. A place with the same name and position as one an earlier import made is merged into it. A trip with the same place name, date, notes and attributes updates the trip an earlier import made.

## What a merge changes

When a row merges into a place you already have, **Merge settings** on the confirm step decides which value wins. It appears only when something will merge.

- Name and position never change.
- Other names and sources are added to, never replaced.
- A field that is empty on your place is filled in from the file.
- An empty cell in your file never clears a value you already have.
- Where both have a value, it is your choice. There is a switch for **Notes** and one for each attribute of the place's type. Each says **Keep what's already there** or **Use the value from your file**.

Everything starts on **Keep what's already there**, and Logjam remembers your changes for the next import.

## Read the summary

When the import finishes, the dialog shows what it did.

- For places: **Created**, **Merged** and **Kept as they were**. Each merge is listed as the name in your file, an arrow, and the place it went into.
- For trips: **Imported**, **Updated**, **Linked to a place**, **Without a place** and **Discarded**.
- **Skipped rows**, **Left empty** and **Problems** list anything that needs a look.

## Undo an import

The result screen has **Undo this import**. It asks first:

> Every place and trip this import created is deleted. For a day after the import, places and trips it changed also go back to the values they had before it, except fields you've changed since, which stay as you left them. This can't be undone.

Undo does two things:

- It deletes the places and trips the import created.
- For places and trips it merged into or updated, it puts back the values they had, field by field. This works for 24 hours after the import. A field you've edited since stays as you left it. Editing one attribute only keeps that attribute.

After 24 hours, Undo still deletes what the import created, but it can't restore what the import changed.

Undo is on the result screen only. Once you close the dialog, there is no way to undo that import.

## Add a GPX, KML or GeoJSON file

A GPX, KML or GeoJSON file is a map file, from a GPS unit, a mapping website or a friend. Adding one keeps the file as it is, under **Imports**. It doesn't create places or trips.

- **Logjam Web.** Open **Ways**, choose **Add**, then **Import GPX, KML or GeoJSON**.
- **Logjam GPS.** Open **Saved**, choose **Add to device**, then **Import GPX, KML or GeoJSON**. On the **Imports** tab you can also choose **Import a file**. Logjam GPS also reads KMZ files, using the KML inside.

The file can be up to 20 MB. A file with too many points, or no points or lines Logjam can draw, is refused with a message saying so.

To send an imported file to a friend, see [Friends and sharing](sharing.md). To get it back out as a file, see [Exports](exports.md).

## Other imports

- **Import from RopeWiki** (Logjam Web, in **Places** under **Add**) fetches the public canyon list for your region from ropewiki.com and adds any canyons you don't already have. It updates RopeWiki-sourced canyons you haven't edited, and sets canyons that look like ones you already have aside for you to review. Nothing you've edited is overwritten.
- **Import a GeoPDF file** (Logjam GPS, **Saved** then **Add to device**) imports a GeoPDF from the phone's storage. See [Maps](maps.md) and [Offline](offline.md).

## Download your data

You can download a copy of what Logjam holds for your account. This is on Logjam Web only.

1. Open **Account**.
2. Under **Your data**, choose **Download my data**.

You get a JSON file named `logjam-export-` and the date. Among other things, it holds your places, trips, routes, place types and attributes, friends and shares, and the list of your photos and videos. Other people appear only as a username, never an email address.

It doesn't contain the photos and videos themselves, so it isn't a full backup.

Logjam GPS has no data download. For a single place, a route or a track as a file, see [Exports](exports.md). The privacy policy, at [/privacy.html](/privacy.html), describes what Logjam keeps and your controls over it.
