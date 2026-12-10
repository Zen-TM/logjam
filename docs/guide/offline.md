# Logjam GPS in the field

This page covers using Logjam GPS where there is no signal: saving maps for offline use, recording a track, the compass, using Logjam GPS without an account, how changes sync, and what the battery is spent on.

Many canyons have no signal at all. Do the jobs that need a connection before you leave, and check them at the road.

## What works with no signal

| Works with no signal | Needs a connection |
| --- | --- |
| Your places, trips, tracks and photos: read, add and edit | Saving an offline map |
| Dropping a marker, drawing a route, measuring a distance | Downloading a plan's files |
| Recording a track | Sharing, friends, and answering requests in the **Inbox** |
| The compass and your position dot | Changing a plan |
| Offline maps you saved, and GeoPDFs you imported | Downloading a sharpened area from your account |
| Searching your own places, tracks and routes | Maps that can't be saved: OSM Topo and OSM Cycle Topo |
| Searching place names, if the phone has its own copy | A new forecast, new river gauge readings and a new weather map |
| Plans you opened once with signal | Anything you add to your account, until it syncs |

Over ground you haven't saved, an offline phone has only a rough overview map. See [Save an offline map](#save-an-offline-map).

A row that can't work right now says why: **Needs a connection**, or **Needs an account** if you are using Logjam GPS without one.

## Save an offline map

An offline map is an area of ground saved on the phone so the map, the terrain layers and heights work with no signal. Saving takes a connection.

1. On the map, press **Map tools**, then **Save an offline map**. Or open **Saved**, press **Add**, and choose **Save an offline map**.
2. Move the map and drag the edges of the frame until it holds the ground you need. The top of the screen shows the size, as "≈" and a figure, and how long the save takes.
3. Under the frame, choose which maps to save. In NSW these are SIX Maps Topo, SIX Maps Base Map and SIX Maps Imagery. Pressing one previews it.
4. Under **Detail**, choose how sharp the map is when you zoom in. Each level names the ground it resolves, such as "Detailed, 4 m". More detail takes more space and time.
5. Press **Save this area**.
6. A sheet titled **Name this area** opens, with a name like "Offline map 1". Rename it, or press **Done** to keep the name. The name never holds a place or a coordinate.

The save carries on after you leave the screen. Watch it in **Saved**. Android shows a notification while it runs. If you aren't on Wi-Fi, Logjam GPS asks **Use mobile data?** first.

Every offline map also holds:

- **OSM Vector**, the OpenStreetMap map drawn on the phone
- Elevation data, so profiles, heights at a point and a line's ascent and descent work with no signal
- The terrain layers: contours, slope and hillshade, and land tenure, fire history and coverage
- The latest weather map for the area, about 12 MB, with its age shown
- Your sharpened areas inside the frame, if you are signed in. If the list of them can't be loaded, press **Try again**, or **Save without sharpened areas**.

You don't need an account to save an offline map.

### How big an area can be

An area can be up to about 40 km by 40 km (1,600 km²), with no side longer than 50 km. Choosing more maps or more detail means more to fetch, and a save has a ceiling on that too. If you go over, the screen says **Too large — reduce the area or detail, or pick fewer maps.** If the phone is short of space, it says **Not enough space.** Pick fewer maps or a smaller area.

Logjam GPS never deletes a saved map by itself. To free space, delete one from **Saved**.

### Look after what you saved

Open **Saved** and choose the **Offline maps** filter. Each area is one card, with its layers, size and the day it was saved. Open a card's actions to **Update**, **Rename** or **Delete** it.

**Update** downloads the same area again, with the same maps and detail. If an update fails, the old card stays as it was.

### Use the map with no signal

With no signal, the map draws what is saved. Ground outside your saved maps is washed out, and a line marks the edge of saved ground. If the map you picked isn't saved for where you are, a notice says **No saved map here.**, or tells you to switch to one you saved.

A terrain layer works offline only where its data is saved. Otherwise its switch says **Needs a connection**.

To see exactly what you'll have in the field, open **Choose layers**, then the **Map** tab, and turn on **Use only saved maps**. It makes the map behave as if you had no signal, even when you do. A notice, **Using only saved maps**, reminds you it is on.

Saved data is as it was on the day you saved it. Press **Update** before a trip if the ground may have changed.

## Get a plan ready for offline

A plan you have opened with signal reads on the phone with no signal. Its files come to the phone only when you download them. Writing to a plan always needs a connection.

1. Open the plan's ⋯ menu and choose **Download for the trip**. It shows the price first, such as "14 files, 230 MB".
2. Keep Logjam GPS open until it finishes.
3. A **Downloaded** mark appears on the plan.
4. Choose **Save an offline map of this area** in the same menu. Once it is saved, the plan shows **Offline map saved**.

A plan you haven't downloaded says **Not downloaded yet. Open it once with signal to read it here.** See [Plans](plans.md).

## Record a track

A track is the line of where you walked. Recording works with no signal and with the screen off.

1. On the map, press the record button, **Record track**.
2. Tap the button while it records to open **Recording**, with **Pause**, **Resume** and **Finish**. Press and hold it to finish.
3. Choose **Finish** at **Finish recording?** The track is saved on the phone.

Logjam GPS then says **Recording saved.** and offers **Log a trip**. See [Trips](trips.md).

To throw a recording away, press the discard button in **Recording**. **Discard this recording?** warns that every point is deleted and it can't be undone.

If the phone's storage is full, a notice says **Points aren't being saved**. Finish the recording and free some space.

A recording is saved on the phone. If you have an account, a copy goes up when you have signal. With no account it stays on the phone.

### Choose how often it records

Open Settings, then **Map**. Under **Recording**, **Track detail** sets how often a position is recorded:

| Setting | A recorded position every |
| --- | --- |
| **Finest** | 3 seconds. Shortest battery life. |
| **Detailed** | 10 seconds |
| **Balanced** | 30 seconds. The default. |
| **Battery saver** | 2 minutes. Longest battery life, roughest line. |

While the map is on screen, Logjam GPS records at the finest rate whatever you chose. Your setting applies when the map isn't in front of you. In a gorge with little sky, the extra positions help the line follow where you went.

**Discard track positions less accurate than** drops weak fixes. Choose a distance, or **Keep all**.

Finished tracks are under **Saved**, in the **Tracks** filter. A track's actions include **View stats**, **Continue recording**, **Create route from this**, **Link to a place**, **Send a copy**, **Rename** and **Delete track**.

## Use the compass

Open Settings, then **Map**, and turn on **Compass**. A strip appears at the bottom left of the map. It shows the way you are facing as a bearing, like a dial under a fixed centre line.

**Compass bearings from** sets what the numbers mean:

- **True north** is the default. It matches the map and your GPS position.
- **Magnetic north** shows what a baseplate compass needle shows. The strip carries a small "M". Only the strip's numbers change. The map and your position arrow stay true north.

In NSW, magnetic north is roughly 12° east of true north, so the two settings differ by about that much. The line under **Compass bearings from** states the figure for where you are, or says it is assuming NSW's until the phone has a position.

The round button on the map that finds you has three states. Press it again to move to the next:

- **Show where I am**
- **Following — tap to face your direction**: the map follows you.
- **Facing your direction — tap to stop**: the map turns to face the way you point.

Turn on **Map always north-up** in the same settings if you don't want the map to turn.

**Speed and elevation** adds those readings to the map.

### When the compass is wrong

A badly calibrated compass reads confidently wrong. Another map app on the same phone reads the same sensor, so it agreeing with Logjam GPS proves nothing. With **Compass warnings** on, the map says so:

- **Magnetic interference — move the phone away from metal**
- **Compass needs calibrating — wave the phone in a figure 8**

Press × to hide a warning until Logjam GPS next starts.

If your position is poor, the map says **No GPS signal — the grey arrow is where you last had one.** or **Weak GPS signal**, with how far out your position could be.

## Use Logjam GPS without an account

On the first screen, press **Continue without an account**. Logjam GPS explains, under **Without an account**:

- Everything you record stays on the phone and is never uploaded or backed up. If you lose the phone, it's gone.
- Sharing with friends and sharpened areas from Logjam Web need an account.
- Downloaded maps work without one.

Press **Continue anyway** to go on.

Without an account, these still work: places, markers, trips, photos, tracks, routes, measuring, the compass, offline maps, imported GeoPDFs, and your own place types and attributes. These show **Needs an account**: sharing, friends, the Inbox, plans, sharpened areas from your account, push notifications and **Sync now**.

To add an account later, open **More**, then **Account**, and press **Sign in or create an account**. **Add this phone's data to an account?** then says what will move, for example "The 3 places and 2 trips on this phone will be added to the account you sign in to. This can't be undone." If the account already holds places, you end up with both sets. A lot of photos can take hours to upload, and you can keep using Logjam GPS meanwhile.

## What syncs, and when

With an account, every change is saved on the phone first and goes up when you have signal. Nothing you do in the field waits for the network.

**More** shows how sync is going:

- **Everything's synced**
- "3 changes waiting to sync", with "Saved on this phone. It goes up when you have signal."
- "2 changes need you", when something needs a decision. Open **Account sync issues** to resolve it.

Press **Sync now** to sync at once. It needs a connection.

Settings, then **Offline and storage**, then **Allow on mobile data**, set what may use mobile data instead of waiting for Wi-Fi:

- **LiDAR map auto-downloads**, which only runs if **Sharpened areas** is on under **Fetch automatically**. It is off by default.
- **Place names for search**, a download of about 4 MB a month. Off by default.
- **Syncing trips and places**, usually a few kilobytes. On by default.
- **Uploading photos and videos**, up to 500 MB for a video. Off by default.

**Fetch automatically**, **Sharpened areas** pulls down your sharpened areas when they finish on Logjam Web, so they are ready for the field. It is off by default and needs an account.

## Battery

A flat phone is no use in a canyon. Logjam GPS is built so the screen is the main cost.

- Your position dot and the compass run only while the map is on screen and Logjam GPS is in front. Leave the map tab or lock the phone and they stop. Recording a track is the exception: it carries on.
- Nothing runs on a timer behind a dark screen. Sync doesn't keep trying while the screen is off. Open Logjam GPS with signal, or press **Sync now**, to send what is waiting.
- A map save you started keeps going behind another app, under a notification. A plan download needs Logjam GPS open.
- **Compass** and **Speed and elevation** each say **Uses more battery on the map.** Turn them off when you don't need them.
- **Track detail** trades line quality for battery. See [Record a track](#record-a-track).
- **Keep the screen on** under Settings, **Map**, can be **Never**, **While recording** or **On the map**. A lit screen is the biggest drain, so **Never** is the cheapest.
