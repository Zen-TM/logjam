# Logjam GPS in the field

Many canyons have no signal at all. Save your maps and get your files onto the phone before you leave, then check them while you can still fix things.

## Before you leave

1. [Save an offline map](#save-an-offline-map) of the whole area, including the walk in and out.
2. Going with a [plan](#download-a-plan)? Download it.
3. Open Logjam GPS with signal and let it sync. Route files on your trips keep downloading after that, and only while Logjam GPS is on screen, so give it a few minutes.
4. Turn on aeroplane mode, look over your ground on the map and check the routes you need are there.

With no signal you can still read and edit your places and trips, record a track, draw and measure, use the compass and your position dot, and search what's yours. Sharing, friends, changing a plan, new forecasts and river readings, and saving maps all wait for signal. Searching place names works offline only if the phone has its own copy of them.

## Save an offline map

You need a connection, but no account.

1. On the map, press **+** (the top round button), then **Save an offline map**. You can also go to **Saved**, press **Add**, then **Save an offline map**.
2. Move the map and drag the edges of the frame around the ground you need. The size and download time are shown above.
3. Pick which maps to save. In NSW you can have SIX Maps Topo, NSW Base Map and SIX Maps Imagery, each on a button with a shortened name.
4. Pick a **Detail** level. Finer detail takes more space and time.
5. Press **Save this area**, name it if you like, and press **Done**.

The download keeps going if you leave the screen. Watch it in **Saved** and wait for it to finish. **OSM Topo** and **OSM Cycle Topo** can't be saved.

Every saved area also includes heights, so elevation profiles and climb figures work, and the latest weather map, which shows how old it is. You also get:

- **OSM Vector**, an OpenStreetMap map
- the terrain layers, such as contours, slope and fire history
- more detailed heights, slope and contours where public LiDAR has been published for the ground, with or without an account. They can make the download several times bigger, and the size shown includes them.
- your sharpened areas inside the frame, if you're signed in

Logjam GPS checks for the last two before it saves. If it can't, **Try again**, or save without what it names: **Save without sharpened areas** or **Save without them**.

With no signal, a height, its slope and the profile of a line come from the finest heights on the phone. With signal, finer published heights you haven't saved are used if they arrive within a few seconds.

You can't save an area that's entirely outside NSW, because there's no map there that can be kept offline. Take a [GeoPDF](exports.md#bring-a-geopdf-into-logjam-gps) instead.

One area can be up to about 40 km by 40 km (1,600 km²), with no side over 50 km. If it's too large or the phone is short of space, shrink the frame, lower the detail or pick fewer maps.

### Check and update what you saved

In **Saved**, press the **Offline maps** filter. Each area's **⋮** button has **Update**, **Rename** and **Delete**. Saved maps are as they were on the day you saved them, so press **Update** if the ground may have changed. It also fetches any more detailed heights published since. Do it too if a card says **Needs update** or **Update to save the NSW Base Map**.

With no signal, ground you haven't saved is washed out, with a line around what you have. A rough overview map is all you'll get out there. If it says **No saved map here.** or asks you to switch maps, press the layers button (stacked squares) and pick a map you saved.

### Download a plan

Plans you've joined are kept on your phone, ready to read without signal, unless the trip is over. Open Logjam GPS with signal after you join or a plan changes.

A plan's photos, videos and documents download by themselves on Wi-Fi once the trip starts within 2 weeks. That happens only while Logjam GPS is open. To get them sooner or over mobile data, open the plan, press **⋮**, then **Download files and media**, and keep Logjam GPS open until it finishes. The plan shows **Downloaded** once everything is on the phone, so check for that before you leave.

Its maps never download by themselves: press **⋮**, then **Save an offline map of this area**. See [Plans](plans.md).

## Record a track

Recording works with no signal and with the screen off.

Press the record button (a ring, in the column of round buttons on the map) to start. Press it again for **Pause** and **Finish**, or press and hold to finish. The bin button there throws the recording away, and that can't be undone.

If you see **Points aren't being saved**, finish the recording and free some space.

Where Logjam loses your position for 3 minutes or more while you move at least 100 m, the line is dotted. That is a straight join across the gap, not the way you walked. Don't follow it back.

Finished tracks are in **Saved**, under **Tracks**. A track's **⋮** button lets you view its stats, continue recording, turn it into a route, or **Link to a place** to add it to that place as a route.

With an account, a copy of each recording uploads once you're on Wi-Fi, or over mobile data if you allow [uploads](#mobile-data). So do the positions Logjam GPS left out, such as inaccurate ones. Only you can see those, and they are never part of the track file. With no account everything stays on the phone.

### Recording settings

Press **More**, **Settings**, then **Map**. **Track detail** sets how often a position is recorded while the map is off screen:

| Setting | A position every |
| --- | --- |
| **Finest** | 3 seconds |
| **Detailed** | 10 seconds |
| **Balanced** (the default) | 30 seconds |
| **Battery saver** | 2 minutes |

While you're looking at the map it records every 3 seconds whatever you pick.

**Discard track positions less accurate than** throws out weak GPS fixes, past 50 m unless you change it. In a deep slot every fix may be too weak and nothing gets recorded. **Keep all** gives you a rough line instead.

## Find yourself and use the compass

An arrow on the map shows where you are. Press the crosshair button to have the map follow you, again to turn the map the way you're facing (the button becomes a compass), and once more to stop. A grey arrow is your last known position. **Weak GPS signal** means it could be hundreds of metres out.

For a compass strip along the bottom of the map, turn on **Compass** in **Settings**, **Map**. **Compass bearings from** chooses true or magnetic north. In NSW they differ by about 12°, with magnetic north to the east. Set it to match how you use your paper map and baseplate compass. It changes only the strip's numbers; the map stays true north.

A badly calibrated compass is confidently wrong, and other apps on the same phone read the same sensor. Leave **Compass warnings** on. If it says to move away from metal or wave the phone in a figure 8, do that before trusting a bearing.

## Battery

A flat phone is no use in a canyon, and the lit screen is the biggest drain.

- Lock the phone when you're not looking. A recording carries on.
- Leave **Keep the screen on** (in **Settings**, **Map**) at **Never**, which is how it starts.
- Turn off **Compass** and **Speed and elevation** if you don't need them.
- A slower **Track detail** saves battery and gives a rougher line.

## Use Logjam GPS without an account

Press **Continue without an account** on the first screen, then **Continue anyway**. Everything you record stays on the phone and is never backed up. If you lose the phone, it's gone. Offline maps, recording, places, trips and GeoPDFs all work. Sharing, plans and sharpened areas from your account don't.

To add an account later, open **More**, press **Sign in**, then **Sign in or create an account**. What's on the phone is added to that account, merging with anything already there, and that can't be undone. A canyon you imported from RopeWiki on both is combined into one: where both have a detail, your account's is kept, and anything only on the phone is added. Notes from both are kept. If you share that canyon with friends, they see what was added.

## Syncing

With an account, changes save to the phone first and upload when you have signal. **More** shows whether anything is still waiting, and **Sync now** sends it. If something **needs you**, open **Account sync issues**. Sync doesn't keep retrying with the screen off, so open Logjam GPS when you're back in range.

### Mobile data

Under **More**, **Settings**, **Offline and storage**, **Allow on mobile data** controls what can go without Wi-Fi:

| Setting | Out of the box |
| --- | --- |
| **Syncing trips and places**, including route files | On |
| **Uploading photos and videos**, which also covers your track recordings and imported files | Off |
| **Place names for search** (about 4 MB a month) | Off |
| **Plan files and media**, for trips in the next 2 weeks and plans you've already downloaded (up to 500 MB a video) | Off |
| **LiDAR map auto-downloads** (tens of megabytes each) | Off |

To have sharpened areas download by themselves when they finish on Logjam Web, turn on **Sharpened areas** under **Fetch automatically** on the same screen.
