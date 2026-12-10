# Places

This page covers how to add, describe, find, change and delete places, and how place types and attributes shape what you record.

## What a place is

A place is a point you want to remember: a canyon, a campsite, a carpark, the exit. It has a name, a position and a type, and it can hold notes, photos, attributes, links and a route.

Your places are private. A friend sees a place only if you share it, and the people in a plan see a place only if you add it to that plan. See [Sharing a place](sharing.md) and [Plans](plans.md).

## Add a place

On Logjam Web:

1. Open **Places** and choose **Add**, then **Add a place**.
2. Choose a **Type**. The type decides which attributes the form asks for.
3. Enter a **Name**. A place needs a name.
4. Set the position. Type a **Latitude** and **Longitude** in decimal degrees (WGS84), or choose **Select on map** and press the map.
5. Fill in anything else you know. See the sections below.
6. Choose **Add place**.

On Logjam GPS, open **Places** and choose **Add a place**. The form has the same sections.

You can also start from the map. Press a spot, choose **Options**, then **Add a place here**. On Logjam GPS, press and hold the map and choose **Add a place here** from **What goes here?**.

On Logjam GPS, **Drop a marker here** saves a quick pin with no form. It is a place of the type Marker, named "Marker 1", "Marker 2" and so on. Choose **Name it** on the message that follows to give it a real name.

To bring in a list you already have, see [Importing](importing.md).

## Place types

A place type is a kind of place. It gives the place a colour and an icon on the map and in lists, and it decides which attributes the place has.

### Built in

Logjam has three built-in types.

- **Canyon** has grades, a quality rating, a time, and abseil counts.
- **Campsite** has a capacity, two yes or no questions, and a quality rating.
- **Marker** has no attributes of its own.

A built-in type gets a tab on the **Place type** rail of **Places** once you have a place of that type. The first tab, **All**, shows every place.

### Make your own

Use your own type for anything else: a lookout, a swimming hole, a carpark.

1. Open **Settings**. Under "Your own place types", open **Place types**.
2. Choose **Add a place type**. You can also choose **New type** on the type rail of **Places**.
3. Enter a **Name**. It can't match another type you can see, including a built-in one.
4. Choose an **Icon** and a **Colour**. The colours are Banksia orange, Ochre, Wattle, Lichen, Scrub green, Fern, Pool teal, Water blue, Dusk blue, Heath pink, Clay rose and Stone.
5. Save. Logjam then offers the attributes a place of that type asks for. Add what you record there, such as a depth or a grade, or choose **Done**.

A type you make has a tab on the rail from the moment you save it, even with no places.

On the map, a ring around a pin means a friend shared the place with you.

### Change, merge or delete a type

Open the type from the same list to change its name, icon or colour.

To delete a type, it must have no places. A type with places can be merged into another type on Logjam Web, using **Merge into another type**. The merged type is then deleted. Values the other type has no attribute for are kept on each place, and can be added to it later. On Logjam GPS, change the places to another type, or merge on Logjam Web.

### Change a place's type

Edit the place and choose a different **Type**. Values the new type has no attribute for are kept, in a section called "Doesn't fit this type". Open one and choose what it becomes:

- **Create a new attribute for this place type**
- **Add to notes as text**
- **Discard**

The same section appears on a place you copied from a friend, for values that came with it.

## Attributes

An attribute is a question you answer about a place, such as "Hours" or "Has a water source?". The attributes a place asks for come from its type. The place page shows only the attributes you answered.

### Built-in attributes

Built-in attributes come with Logjam, so you can't change or delete them.

| Type | Attribute | What it records |
| --- | --- | --- |
| Canyon | **V grade** | 1 to 7. Vertical technical difficulty, on the French rating system. |
| Canyon | **A grade** | 1 to 7. Aquatic difficulty of the water sections, on the French rating system. |
| Canyon | **Commitment** | 1 to 6. How hard the canyon is to escape or retreat from once committed. |
| Canyon, Campsite | **Quality** | 1 to 5. Your own verdict: 1 is unremarkable, 5 is exceptional. |
| Canyon | **Hours** | How long it takes an average group, car to car. |
| Canyon | **Pitches** | How many abseils. |
| Canyon | **Longest pitch** | The longest single abseil, measured along the rope. In metres. |
| Canyon | **ACA technical** | 1 to 4. Technical difficulty of the descent, on the American Canyoneering Association rating system. |
| Canyon | **ACA water** | A to C4. How much and how powerful the water is, from little or none (A) to the most powerful (C4). |
| Canyon | **ACA time** | I to VI. How long the canyon takes. |
| Canyon | **ACA risk** | PG to XX. How dangerous the canyon is beyond its technical difficulty. |
| Campsite | **Capacity** | A whole number. |
| Campsite | **Is a cave?** | Yes or no. |
| Campsite | **Has a water source?** | Yes or no. |

A number with a small range, such as V grade, is a row of stops you press. The first stop, "—", leaves it unset.

### Grades

The three French grade attributes show together as one grade. A canyon with V grade 3, A grade 4 and Commitment 3 shows as **v3a4III**. A grade you leave out is left out of the text.

The grade appears at the top of the place page and in the place list. In **Places**, choose **Sort and filter** and sort by **Easiest first**, or filter by attribute.

### Add your own attribute

1. Open **Settings**. Under "Your own attributes", open **Place attributes**. For a trip attribute, open **Trip attributes** instead.
2. Choose **Add an attribute**.
3. Enter a name. An example is "Water level".
4. Choose what it holds: **Text**, **Integer**, **Decimal**, **Date** or **Yes / No**. On Logjam Web you can't change the type after you create it.
5. For a number, you can limit it to a range with **Bounded**, **Min** and **Max**.
6. Under **Where it appears**, choose **All types, including ones I add later**, or tick the place types it belongs to.
7. Save.

The attribute then appears on the form and the page of every place of those types. You can also choose **Add an attribute** from a place type's own attributes.

Deleting an attribute removes it from every place. Logjam says how many places have a value for it before you confirm.

## Notes, other names and sources

- **Notes** are free text. A friend you share the place with can read them. Notes on a trip stay private.
- **Also known as** holds other names for the place. Separate them with commas. They are searchable too.
- **Sources** are links to where you learned about the place. Choose **Add a source**, then enter a **Label** and a **Link** that starts with http:// or https://. A place imported from RopeWiki carries its source here.

## Photos and videos

Add photos and videos to a place you own.

On Logjam Web, open the place and use the **Photos & videos** section: drop files on it or choose it to pick files. Photos can be JPEG, PNG or WebP, up to 30 MB. Videos can be MP4, MOV or WebM, up to 500 MB.

On Logjam GPS, open the place and choose **Add a photo or video**, then **Take photo**, **Record video** or **Choose from library**. Press and hold a photo to delete it.

Photos and videos count against your storage, which you can see on **Account**. Deleting one can't be undone.

## A route on a place

A place can hold one route. It is the line you walk to the canyon or through it.

On the place page, in the **Route** section, choose **Add a way**. You can choose a route you drew, draw one on the map, use a recorded track, use an imported file, or upload a .gpx or .kml file. If the place already has a route, Logjam asks before it replaces it.

Friends you share the place with can see its linked routes.

## Link places together

A link ties two places together so you can hop between them: a canyon and its carpark, its campsite, its exit.

1. Open the place and find **Linked places**.
2. Choose **Link a place** and pick the other place.
3. To undo it, open the menu on the linked place and choose **Unlink from this place**. Both places are kept.

A place can link to up to 20 others. Linking doesn't share anything, and a friend you share a place with doesn't get its links.

## Find a place

**Places** lists your places. Type in **Search places** to search names, including other names. Use the rail to pick a type.

**Sort and filter** narrows the list. You can sort by **Name**, **Recently added**, **Easiest first** or **Best rated**. You can filter by **Status** (**Not visited**, **Visited**, **Shared**), by attribute, by **Location**, by **Source** and by date. A place counts as visited once you have logged one trip to it.

On Logjam GPS the sheet also has **Only filtered places**, which narrows the map to match the list.

## The place page

Open a place to see its page. From top to bottom it shows:

- its type, its grade, and whether you have visited it
- the **Position**, with the coordinates and grid reference, which you can copy
- its attributes
- **Notes**, **Sources**, **Photos & videos** and **Route**
- **Weather**, with **Show the weather here**
- **River gauge**, where Logjam has readings for the area, to choose with **Choose a river gauge**
- **Linked places**
- **Your trips**, the trips you logged to this place
- **Shared with**, the friends who can see it

On Logjam GPS you can hand the position to a maps app with **Open in a maps app**.

The buttons at the top are **Show on map** and **Log a trip here**. **Show on map** is missing on a wide Logjam Web window, because the map is already beside the page. The three dots hold the rest: **Edit place**, **Export…**, **Share…** (**Share** on Logjam GPS) and **Delete place**. Logjam Web adds **Make a map here** and **Sharpen an area here**, which are covered in [Maps](maps.md). To take a place out as a file, see [Exports](exports.md).

## Edit a place

Open the place, open the three dots and choose **Edit place**. Change what you want and choose **Save changes**.

On Logjam GPS, the edit form takes photos and a route only while you add a place. Change an existing place's photos and route on its page.

## Delete a place

Open the place, open the three dots and choose **Delete place**. You can also select several places in the list and delete them together. On Logjam Web, tick them. On Logjam GPS, press and hold a row.

A deleted place takes its notes, photos and shares with it. Routes, and any track you recorded or file you imported and linked to the place, stay in your account, unlinked. Trips that link to it stay, unlinked. You can't undo it.

## Places shared with you

A place a friend shared with you is theirs. You can read it, but you can't edit or delete it. Open the three dots to choose **Save a copy**, which makes it yours. **Save a copy and remove** does that and drops the share. **Remove from my account** just drops the share. See [Sharing a place](sharing.md).

## Next

- [Trips](trips.md): log a trip to a place.
- [Importing](importing.md): bring in places from a file or RopeWiki.
- [Sharing a place](sharing.md): choose who sees a place.
