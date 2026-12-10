# Maps you take away

This page covers printing a GeoPDF, bringing a GeoPDF into Logjam GPS, making a map file for QGIS or a GPS app, and sharpening an area with LiDAR you supply.

Logjam Web makes the files. Logjam GPS carries the results into the field. Making a map is easier on a bigger screen.

## Print a GeoPDF

A GeoPDF is a PDF map that knows where it is on the ground. You can print it, or open it in Logjam GPS or another map app and see your position on it.

Logjam Web draws the GeoPDF in your browser. The title and the places you put on it never leave your browser. Nothing is stored, shared, emailed or charged against your credits, and there is no history of past prints. To draw the page, your browser reads the map for the area you pick from Logjam's map files and, for OSM Topo and the SIX Maps layers, from those providers, who can see which ground you are printing.

1. Press **Tools**, then **Make a map**.
2. Under **Format**, choose **GeoPDF**.
3. Choose the area. Use **Pick on the map** and drag a frame, or **Type the coordinates** as latitude and longitude, or as an easting and northing.
4. Choose the **Paper**: **A2**, **A3**, **A4**, **A5** or **Custom**, and **Portrait** or **Landscape**.
5. Choose the **Scale**, such as 1:25,000. At 1:25,000, 1 cm on the paper is 250 m on the ground. **Other** takes a scale of your own.
6. Under **Base layer**, pick the map. Add **Terrain** layers: **Contours**, **Slope** and **Hillshade**. Add **Overlays**: **My places**, **Shared places**, **Land tenure**, and **Vegetation** if one of your sharpened areas overlaps the frame.
7. Under map elements, choose what to print: **Title**, **North arrow (TN / GN / MN)**, **Scale text**, **Scale bar** and **Grid lines**. **File name** is optional, and Logjam adds ".pdf".
8. Press **Make it**.

Logjam Web reads the map data it needs, draws the page and downloads it. The dialog shows "Getting the map ready.", "Drawing the map." and "Putting the PDF together." Then "Your GeoPDF is downloading." appears.

A few things to know:

- **Base layer** only lists maps that can be printed. OSM Cycle Topo isn't there, because its provider doesn't allow it. The others are OSM Vector, OSM Topo, SIX Maps Topo, SIX Maps Base Map and SIX Maps Imagery.
- **Shared places** are off until you turn them on. Places shared with you are never printed unless you choose to.
- Printing needs a recent browser: Safari 17, Chrome 114 or Firefox 125, or newer. In an older one, the dialog says so instead of trying.
- A very big page may not be possible. If so, Logjam Web says "That GeoPDF is too large to make. Try a smaller paper size or a smaller area." If the map can't be read, it says "Couldn't make the GeoPDF. Check your connection, or try another map."
- Printing needs a connection, because it reads map data as it draws.

## Bring a GeoPDF into Logjam GPS

Logjam GPS can import a GeoPDF made by Logjam Web or by another map maker. It becomes a map on the phone, with your position on it, and works with no signal. It works without an account, too.

1. Open **Saved**, press **Add**, then **Import a GeoPDF file**. If there are none yet, the empty screen has **Import a GeoPDF**.
2. Pick the PDF. You can also open or share a PDF into Logjam GPS from another app.
3. Watch the progress card. It reads the file, reads the georeferencing, works out the map data, renders it and finishes.

Logjam GPS imports one GeoPDF at a time, in the background. You can leave the screen. If you close Logjam GPS part way, **Saved** says "Import paused — resume it from Saved."

When it finishes, the map fits to the GeoPDF. It is listed in **Saved** under **GeoPDFs**, and in the **Overlays** tab as **GeoPDF maps**, a switch that shows or hides it. See [The map](maps.md).

A GeoPDF can't be imported if:

- It is over 64 MB. The message is "This PDF is too large to import (64 MB limit)."
- It isn't a PDF Logjam GPS can read, or is encrypted.
- It has no georeferencing, so Logjam GPS can't place it on the map.
- It uses a map projection Logjam GPS doesn't support.
- It covers too much ground, or the phone is short of space.

If the PDF's control points disagree, Logjam GPS still imports it and warns that it "may be up to" a number of metres "out of position". Take that as a limit on how far to trust the position on that map.

Logjam GPS opens GPX, KML, KMZ and GeoJSON files by the same route. See [Importing](importing.md).

## Make a map for QGIS or a GPS app

**Make a map** can also produce a file of terrain for GIS software or another GPS app. Logjam makes it on its own computers, so it takes a while and uses processing credits.

1. Press **Tools**, then **Make a map**.
2. Under **Format**, choose one:
   - **GeoTIFF**: a .zip of rasters, for QGIS or ArcGIS. It holds heights in metres, slope in degrees and hillshade.
   - **GeoPackage**: one file for QGIS. It holds the same rasters, and the contours as lines that carry their height.
   - **MBTiles**: map data for Gaia, Locus or OruxMaps, drawn over their own map. It holds slope, hillshade and contours, with slope in your slope bands as they are now. It has no heights.
3. Choose the area, with **Pick on the map** or **Type the coordinates**. A map can be up to 100 km on a side. Splitting a big area into several maps is the way round that.
4. Under **Include**, pick the layers. You need at least one.
5. Press **Make it**.

Where the area holds one of your sharpened areas, or one shared with you, the map uses it at its own finer detail.

The dialog says it comes to your **Inbox**, and downloads itself if this tab is still open. A map file is kept for 7 days. After that, the **Inbox** says "That map file has expired or was deleted. Map files are kept for 7 days." To get one again, make it again.

A map still being made can't be deleted. If it fails, the **Inbox** says "This map couldn't be made. Start it again."

These files show terrain from the NSW 5 m elevation model, and from your LiDAR where you sharpened. They may be wrong or out of date. Don't rely on them in place of your own navigation, judgement or rescue planning.

Terrain data covers NSW. For ground with none, the dialog says "Terrain isn't available for that area. Choose an area where it is."

## Sharpen an area

A sharpened area redraws contours, slope and hillshade from LiDAR you supply. They are drawn at the survey's own detail, instead of the statewide layers'. It can also draw how thick the scrub is. It is yours alone until you share it with a friend.

LiDAR is a survey of the ground made from the air. You order it from a service called ELVIS for the area you want, and ELVIS emails you a ZIP file.

### Order the LiDAR

On Logjam Web, press **Tools**, then **Sharpen an area**. If you haven't got a ZIP yet, press **Haven't got one? Order LiDAR from ELVIS**. It takes you through four steps:

1. **Mark out what you want covered.** Press **Draw the area** and **Download its shapefile**.
2. **Order the data from ELVIS.** In ELVIS, choose Order Data, then Load File, then Search.
3. **Take the 1 m or 2 m DEM**, not the 5 m one. Take Point Clouds too if you want the scrub layer.
4. **Have it sent to you.** Choose Industry, then Recreation, enter your email and order the datasets. ELVIS emails a link to the ZIP.

### Send it to Logjam Web

1. In **Sharpen an area**, drop the ZIP on the dialog. You don't need to unzip it.
2. Check the summary: **Survey**, **Mode**, **Areas**, **Point clouds**, **DEM** and **Size**. **Credits** shows how many credits it will probably take, or says Logjam can't tell yet.
3. Under **Name**, name the area.
4. If the ZIP has point clouds, tick **Vegetation (experimental)** to draw scrub density too. It takes longer.
5. Press **Make it**, and keep the window open while the ZIP uploads.

Then Logjam Web says the area "is being sharpened" and about how long it takes. You can close the window. When it finishes, you get a notification in your **Inbox** and, if you left the email setting on, an email.

Logjam Web can refuse for these reasons:

- **Storage quota is full.** Delete old sharpened areas to free space, then try again.
- Not enough processing credits. The message says how many it needs and when your allowance resets.
- The ZIP is too large, or holds too much data. Choose a smaller area.
- No LiDAR survey covers the spot, or Logjam's terrain there is already at 1 m. Then there is nothing to sharpen.

If the area is too large for the vegetation layer, the area is still made, without it. A note says so.

### Use a sharpened area

A sharpened area draws over the statewide layers wherever you turn the layers on. Under **Terrain**, **Vegetation** appears when an area has the layer. Terrain heights, such as a point's **Elevation** and a line's **Ascent**, use it too.

On Logjam Web, **Sharpened areas** under **Terrain** opens a list. Press a row to fly there. A row's ⋯ menu has:

- **Make a map…**, which opens **Make a map** over the area. Anyone it is shared with can do this.
- **Share…**, which shares it with a friend. See [Sharing a place](sharing.md).
- **Delete**, if you own it. Friends you shared it with lose it too. A map file already made from it stays until it expires.
- **Remove**, if it was shared with you. It removes it from your account.

On Logjam GPS, sharpened areas are under **Saved**, in the **Sharpened areas** filter. An area ready on your account shows **Available to download**. Press **Save <name> for offline use** to put it on the phone. If you turn on **Sharpened areas** under **Fetch automatically** in Settings, then **Offline and storage**, Logjam GPS downloads an area when it finishes on Logjam Web. Logjam GPS can't sharpen an area itself. Saving an offline map also includes the sharpened areas inside its frame. See [Logjam GPS in the field](offline.md).

## Credits and limits

Sharpening an area, and making a GeoTIFF, GeoPackage or MBTiles map, run on Logjam's own computers. They use **Processing credits this month**. One credit is a minute of one processor. The count resets each month.

Printing a GeoPDF doesn't use credits. Neither does importing one.

See where you stand on the **Account** page of Logjam Web:

- **Processing credits this month**, with the date it resets.
- **Storage**, for photos, videos and sharpened areas. A made map file isn't counted, because it is deleted after 7 days.

A GeoTIFF, GeoPackage or MBTiles map is charged for the time it takes, so its cost isn't known until it has run. A sharpened area gives an estimate first. Logjam Web shows the estimate in credit-hours once it reaches 90 credits.

Limits to keep in mind:

| Limit | Applies to |
| --- | --- |
| 100 km on a side | A GeoTIFF, GeoPackage or MBTiles map |
| 7 days | How long a made map file is kept |
| 64 MB | The biggest GeoPDF Logjam GPS imports |
| One at a time | GeoPDF imports on Logjam GPS |

Logjam also warns you when you near a monthly download limit, and tells you when you have reached it.

## Get an email when a job finishes

Making a map and sharpening an area both take a while, so Logjam can email you when they finish or fail.

1. Open **Settings**, then **Notifications**.
2. Under **Email me about**, turn **LiDAR maps** on or off. It covers a sharpened area finishing or failing.
3. Turn **Print and GIS maps** on or off. It covers a map you made with **Make a map**, in GeoTIFF, GeoPackage or MBTiles.

Both are on by default. A job that fails or runs out of time sends the failure email.

You get a row in your **Inbox** whatever the email setting is, such as "GEOTIFF map ready" or "<name> map failed". On Logjam GPS, you also get a push notification where you have allowed them.

A GeoPDF is made in your browser while you wait, so there is nothing to email.
