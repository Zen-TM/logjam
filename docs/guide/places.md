# Places

A place is any spot you want to remember: a canyon, a campsite, a carpark, an exit. It has a name, a position and a type, and can hold notes, photos, a route and more. It's yours alone unless you [share it](sharing.md) or add it to a [plan](plans.md).

## Add a place

On Logjam Web, open **Places**, press **Add**, then **Add a place**. On Logjam GPS, open **Places** and press **Add a place** (once you've scrolled down, it shrinks to a map pin with a +).

Pick the **Type** first, because it decides what else the form asks. A place needs a name and a position. Everything else can wait. Press **Add place** when you're done.

For **Position**, paste or type whatever you have: decimal degrees, degrees-minutes-seconds or a grid reference. Or press **Select on map**. A short reference such as GR 441 103 is read near the area you were looking at, so check the **Reads as** line under the box.

You can also start from the map: press a spot, then **Options**, then **Add a place here**.

In a hurry on Logjam GPS? Press and hold the map and choose **Drop a marker here**. It saves a pin straight away with a name like "Marker 1". Press **Name it** on the message that pops up to rename it.

Got a list already? See [Importing](importing.md).

## Place types

The type gives a place its icon and colour, and decides which attributes it has. **Canyon**, **Campsite** and **Marker** are built in.

The buttons across the top of **Places** filter by type. A built-in type appears there once you have a place of that type.

### Make your own type

For a lookout or a swimming hole, press **New type** at the end of that row. You can also go to **Settings**, then **Place types**, then **Add a place type**. Give it a name, an icon and a colour, and save. Logjam then offers to add attributes for it.

### Change, merge or delete a type

Your types are listed under **Settings**, then **Place types**. You can only delete a type that has no places in it.

On Logjam Web, the **⋮** menu beside a type with places in it also has **Merge into another type**. It moves the places across and deletes the old type.

To change one place's type, edit the place and pick another **Type**. You don't lose anything: values the new type has no room for sit on the place's page under **Doesn't fit this type**. Open one to make it an attribute, add it to the notes or discard it. On Logjam GPS that needs a connection.

## Attributes

Attributes are the things you record about a place. Only the ones you fill in show on its page.

Canyons come with:

- **V grade** (vertical) and **A grade** (water), 1 to 7, and **Commitment** (how hard it is to get out), 1 to 6. Together they show as something like `v3a4III`.
- **Quality**, 1 to 5, your own verdict.
- **Hours** for an average group, car to car.
- **Pitches** (the number of abseils) and **Longest pitch** (measured along the rope).

Campsites come with capacity, quality, whether it's a cave and whether there's water. Markers have none.

### Add your own attribute

1. Open **Settings**, then **Place attributes**.
2. Press **Add an attribute**.
3. Name it (say, "Water level") and choose what it holds: text, a number, a date or yes/no. On Logjam Web you can't change that later.
4. Choose which place types get it, and save.

Deleting an attribute removes its values from every place. You're told how many before you confirm.

## Notes, other names and sources

Friends you share a place with can read its **Notes**. Notes on your [trips](trips.md) stay private.

**Also known as** takes other names, separated by commas, and search finds them. Under **Sources**, **Add a source** records where you heard about the place: a label, and a web link if there is one.

## Photos and videos

On Logjam Web, drop files on the box under **Photos & videos**, or click it. On Logjam GPS, press the **+** button marked **Add** under the same heading. Press and hold a photo to delete it.

Photos can be JPEG, PNG or WebP up to 30 MB. Videos can be MP4, MOV or WebM up to 500 MB. Both count against your storage, shown on **Account**, and deleting one can't be undone.

Logjam strips location data out of photos before uploading them. Videos upload as they are, so they may still carry where they were filmed.

## Routes on a place

A place can have several routes, such as a walk in and a long exit. Under **Routes**, press **Add a way**. You can pick or draw a route, use a recorded track or imported file, or upload a GPX, KML or GeoJSON file. Friends you share the place with can see them.

Routes you pick or draw add up, to 20 on a place. A recorded track, imported file or uploaded file is different: a place holds one, and using **Add a way** after it replaces it. You're asked first.

## Points on a place

Points mark the spots you want to find again: an abseil, an exit, a carpark, a water drop. Each has a name, a position and, if you like, a note such as "25 m, tree on the left". Add them on Logjam Web or Logjam GPS. On Logjam GPS it works with no signal.

Under **Points**, press **Add a point**. Type its position, or press **Select on map** and click or tap the spot. On Logjam GPS you can also press **Use my position**. The **⋮** beside a point lets you edit it, move it up or down the list, or delete it. A place can have up to 50.

On the map, points appear once you zoom in close, and the open place's points show at any zoom. They follow the **Places** switch and your filters. On Logjam GPS, **Place points** under **Places** in **Overlays** turns them off by themselves. Click or tap one to open its place. Search doesn't find points.

Friends you share the place with can see its points, including ones you add later. So can everyone in a plan the place is added to.

## Linked places

Link a canyon to its carpark, campsite or exit so you can jump between them. Find **Linked places** on the place's page, then use **Link a place**. To undo it, press the **⋮** beside the linked place and choose **Unlink from this place**.

A place can have up to 20 links. Sharing a place doesn't share its links or the places on the other end.

## Find a place

Type in **Search places** (other names count), or pick a type from the row above the list. The sliders button at the top opens **Sort and filter**, where you can sort by grade or rating and filter by things like whether you've visited. A place counts as visited once you've logged a trip there. On Logjam GPS, **Only filtered places** applies the same filter to the map.

On the map, a small green tick on a pin means you've been there. A small person means a friend shared it with you.

## The place page

Open a place to see its grade, coordinates and grid reference (both can be copied), everything you've recorded, the weather, a river gauge where one is available, and your trips there. Once you've shared it, headings tell you which parts your friend can see.

**Log a trip here** is near the top. So is **Show on map**, when the map isn't already beside the page. The **⋮** menu has the rest, including:

- **Edit place** and **Delete place**
- **Share…** (**Share** on Logjam GPS): see [Sharing](sharing.md)
- **Export…**, **Make a map here** and **Sharpen an area here** on Logjam Web: see [Exports](exports.md)
- **Export…** and **Navigate here** on Logjam GPS. **Navigate here** gives a live distance and bearing, not a walking route

Logjam GPS also has **Open in a maps app**, under the coordinates.

## Delete a place

Its notes, photos, uploaded track files and shares go with it, and there's no undo. Trips stay, and so do routes, recordings and imported files that were linked to it. They're just unlinked.

To delete several at once on Logjam Web, click the icon at the left of each row to tick it. On Logjam GPS, press and hold a row to start selecting.

## Places shared with you

These still belong to your friend, so you can't edit them or log a trip to them. Choose **Save a copy** from the **⋮** menu to get your own. The same menu removes the share, reports the place or blocks its owner: see [Sharing](sharing.md).
