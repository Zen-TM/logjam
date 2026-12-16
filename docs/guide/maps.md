# The map

This page covers the maps and layers you can draw, what each layer shows and where its data comes from, and how to measure a distance, search for a location and ask what is at a point.

Logjam's own layers cover New South Wales. Where the map shows ground a layer has no data for, that layer's switch says **Not available here**.

## Open the layers

On Logjam Web, press **Layers**. On Logjam GPS, press **Choose layers**. Both open the same four tabs:

- **Map** picks the map drawn under everything else.
- **Terrain** has the layers that show the shape of the ground.
- **Overlays** has your places and lines, and the public layers for land, fire, mobile coverage and rivers.
- **Weather** has the weather map.

Each layer is a switch. A layer with a help button opens its key, what its source gets wrong and its credit.

## Choose a map

The **Map** tab lists the maps on offer for the ground on screen.

| Map | What it shows | On Logjam GPS with no signal |
| --- | --- | --- |
| **OSM Vector** | OpenStreetMap roads, tracks and names, drawn by your device from Logjam's own copy of NSW | Yes, once saved |
| **OSM Topo** | A topographic map with printed contours | No |
| **OSM Cycle Topo** | A topographic map for cycling | No |
| **SIX Maps Topo** | The NSW topographic map | Yes, once saved |
| **SIX Maps Base Map** | The NSW map of roads and place names | Yes, once saved |
| **SIX Maps Imagery** | Aerial photographs of NSW | Yes, once saved |

OSM Vector and the three SIX Maps are listed where the map shows New South Wales. Elsewhere you get OSM Topo and OSM Cycle Topo. In NSW, Logjam opens on SIX Maps Topo until you pick another.

If a map's provider stops answering, Logjam shows another map and says so. Your pick comes back when the provider does.

On Logjam GPS, the **Map** tab also has **Use only saved maps**, "Even when you have signal". It makes the map draw only what is saved on the phone. See [Logjam GPS in the field](offline.md).

## Show the shape of the ground

The **Terrain** tab has these switches:

- **Contours**: a line every 10 m of height, with a heavier labelled line every 50 m. Contours draw only when you have zoomed in a little.
- **Slope**: ground coloured by steepness. An easy walk is under 10°, a steep scramble is around 30° and a cliff is 45° or more. Ground flatter than the first band has no colour. Slope is stored in whole degrees. Open **Slope bands** to change the angles and colours.
- **Hillshade**: ridges and gullies stand out.
- **Vegetation**: scrub density for bushbashing, from one of your sharpened areas. This switch appears only when a sharpened area of yours has a vegetation layer.
- **Sharpened areas**: your own LiDAR maps. On Logjam Web this row opens the list. On Logjam GPS they are under **Saved**. See [Maps you take away](exports.md).

Contours, slope and hillshade are drawn from the NSW 5 m elevation model.

A switch can be dimmed for a reason it states:

- **This map prints its own** is under **Contours** when the map already prints contours: OSM Topo, OSM Cycle Topo, SIX Maps Topo and SIX Maps Base Map.
- **The photos have their own shadows** is under **Hillshade** over SIX Maps Imagery.
- **Needs a connection** is shown on Logjam GPS with no signal when that layer isn't saved on the phone.

On Logjam Web, **3D terrain** draws the ground in three dimensions from the same heights.

## Turn on overlays

The **Overlays** tab lists these rows. Press a row's help button for its key.

| Overlay | What it shows | Where it comes from |
| --- | --- | --- |
| **Places** | Your places as pins. On by default. | Your account |
| **Ways** | Every line you have: routes you drew, files you imported and tracks you recorded | Your account |
| **GeoPDF maps** | The GeoPDFs you imported. Logjam GPS only. | Your phone |
| **Land tenure** | Who holds the land: **Private land**, **National park**, **State forest**, **Crown leasehold**, **Crown land**, **Aboriginal Area** or **Tenure unresolved** | NSW Land Tenure, December 2024, from NSW Department of Primary Industries and Regional Development |
| **Fire history** | How long since the ground last burnt. The darkest colour is within the year. It fades out by 10 years. | NPWS Fire History: Wildfires and Prescribed Burns, from NSW National Parks and Wildlife Service |
| **Coverage** | Hatching where your carrier's model predicts no mobile reception | ACCC Mobile Infrastructure Report data |
| **River gauges** | Gauges you can press for a reading. Off by default. | WaterNSW |
| **MGA grid** | Grid lines in the grid your coordinates use. Off by default. | Logjam |

On Logjam GPS, **Places** and **Ways** open into smaller switches. **Places** has **Shared with me**. **Ways** has **My routes**, **Place routes**, **Imported ways** and **Tracks**.

The last row, **Import a file**, brings in GPX, KML or GeoJSON. See [Importing](importing.md).

Some notes on what these layers can't tell you:

- **Land tenure** shows who holds the land, not whether you may enter it. Crossing private land is up to its owner. Land Council freehold can show as private land. Roads, waterways and public areas aren't properly mapped around Sydney and Wollongong.
- **Fire history** only shows fires National Parks and Wildlife Service mapped. A fire it didn't map, often on private land, has no colour. It shows from a wider view than **Coverage**, which shows only once you have zoomed in close.
- **Coverage** is a prediction. Valley and canyon floors are where it is most often wrong. A reseller on Telstra's network may get less than Telstra's own map shows. Until you choose a carrier (**Telstra**, **Optus** or **TPG**) the row says **Choose your carrier** and draws nothing.

## Read the weather map

Open the **Weather** tab and turn on **Show weather**. Under **Show**, pick what the map draws:

- **Rain**, in millimetres an hour
- **Temperature**
- **Wind** and **Gusts**, which also draw arrows
- **Rain accumulation**, with a period of **Past 7 days**, **Past 72 h**, **Past 24 h**, **Next 24 h** or **Next 72 h**

A bar over the map moves through time. Press **Play** or **Pause**, or step with **Earlier** and **Later**. A greyed rain period isn't in the current run or has run out. Press **Hide the weather map** to close it.

The weather map is ECMWF's forecast, in cells about 9 km across. It shows the big systems, not a storm over one catchment. Past rain on the map is the model's estimate of what fell, not a gauge's. Its credit is "Weather data by Open-Meteo.com (CC BY 4.0), ECMWF IFS".

Logjam checks for a new forecast every hour and builds the weather map when one is out, a few times a day, so it can be several hours old. The bar over the map says how old it is. The files are the same for everyone. Your device reads them. Nothing about you or your position is sent to get them.

On Logjam GPS, an offline map you save also keeps the latest weather map for that area, about 12 MB. It shows how old it is.

### Get a forecast for one spot

1. Press the spot on the map. Or open a place.
2. Choose **Options**, then **Show the weather here**.

You get three rows of cards that scroll sideways:

- **Next 24 hours**
- **Next 7 days**
- The rain of the past 7 days

The past rain row is measured where it can be. Logjam shows up to three WaterNSW rain gauges within 15 km, each on its own row, named with its distance: for example "Rain gauge at Example Creek, 4.2 km". A day a gauge hasn't reported yet shows **Model**, which is Open-Meteo's figure. With no gauge in range, the row is **Modelled rain, past 7 days**, and where the gauge file loaded it says there is no gauge within 15 km.

Under **Forecast model** you can pick **Best match**, **ECMWF**, **ICON**, **GFS** or **UK Met Office**.

A forecast request asks for one grid cell 0.1° across, about 10 km, plus the spot's height to the nearest 10 m. It never sends your exact spot. It goes from your device straight to Open-Meteo, only when you press **Show the weather here**, and never through Logjam. The [privacy policy](/privacy.html) says more.

On Logjam GPS, the last forecast for each spot is kept and shows its age when you have no signal. **Refresh** then says **Needs a connection**. Logjam Web keeps none.

## Check a river gauge

Turn on **River gauges** in the **Overlays** tab. Press a gauge to open **River gauge**.

- **Level** and **Flow** show the latest reading, and how old it is.
- **Last 7 days** is a graph of the week.
- **View on WaterNSW** opens the gauge's own page.

These are readings, not advice. Logjam never calls a river safe, high or runnable, and nothing is coloured by value.

Readings are not live. Logjam refreshes the gauge files through the day, some gauges more often than others, so read the age beside the figures. If a gauge has sent nothing for a week, the panel says **This gauge has had no reading in the last 7 days.** The credit is "© State of New South Wales through WaterNSW".

Gauge files are public and the same for everyone, so pressing a gauge sends nothing about you to WaterNSW. On Logjam GPS the last copy is kept for use without signal.

## Measure a distance

1. On Logjam Web, press **Tools**, then **Measure distance**. On Logjam GPS, press **Map tools**, then **Measure distance**.
2. Click or tap the map to add points. Each point extends the line.
3. Read **Distance**. **Ascent** and **Descent** appear once Logjam has read the terrain under the line. The lowest and highest ground is shown with "above sea level".

Under **Snap to**, choose what the line follows: **Nothing (straight lines)**, **Trails**, **Creeks & rivers** or **Trails, creeks & rivers**.

Press **Undo the last change** to remove the last point. Press **Clear all points** to start again. A line can have up to 1000 points. Close the tool with the × on Logjam Web, or **Close the tool** on Logjam GPS.

A measurement is a question, not a thing: nothing is saved, so leaving the tool asks nothing. To keep a line, use **Draw a route** from the same tools.

You can also press a point on the map, choose **Options**, then **Measure from here**.

With no signal, Logjam GPS reads heights from offline maps you saved. Over ground you haven't saved, ascent and descent don't appear.

## Search for a location

On Logjam Web, type in the box over the map, which says **Search places and locations**. Press **/** to jump to it when you aren't typing in a field. Matches appear as you type:

- Your places and places shared with you.
- River gauges, by name.
- Named features from OpenStreetMap in NSW, such as creeks, peaks and towns.
- A coordinate you type, as latitude and longitude, or as a grid reference with its zone, easting and northing.

Choose a result and the map flies there and drops a temporary pin. Your recent picks are listed when the box is empty, up to six, and stay on your device only.

The last row, **Search locations for** followed by what you typed, asks OpenStreetMap's public search. Logjam sends it only when you choose that row. What you typed goes to OpenStreetMap, along with the bounds of the region the map shows. Your own view never leaves your device.

On Logjam GPS, use the search bar on the map. Your own places, shared places, tracks, routes and imported files come first, and they never touch the network. River gauges and place names come next. The phone searches its own copy of the NSW place names when it has one, so a name search works with no signal. The copy downloads with your first offline map, and its size is under **Place names for search** in Settings. A phone without the copy needs an account and signal to search by name.

## Ask what is at a point

Press a spot on the map to open **This point**. On Logjam GPS you tap. On Logjam Web you click.

It shows:

- **Coordinates** and **Grid reference**. Press either to copy it.
- **Elevation**. Offline, this needs a saved offline map, or it says **Needs a connection**.
- **Distance** and **Bearing** from you, only if your device already has a position. Logjam never asks for one to show them.
- **Slope**, **Land tenure**, **Last burnt** and **Coverage** for the spot. These are read from Logjam's public map files, so the point isn't sent anywhere.
- The weather map's figure, while that overlay is on.

Choose **Options** for what you can do at the point:

- **Navigate to this point** (Logjam GPS): a live distance and bearing, with nothing saved.
- **Drop a marker here** (Logjam GPS)
- **Draw a route from here**
- **Add a place here**
- **Measure from here**
- **Show the weather here**

On Logjam GPS, press and hold the map to open **What goes here?**, which offers the same verbs except **Show the weather here**. In Settings, under **Map**, **Press and hold the map to** lets you skip that sheet and do one of them straight away. On Logjam Web, right-click to open **This point** already on **Options**.
