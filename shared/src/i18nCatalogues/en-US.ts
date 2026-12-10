import type { Catalogue } from "../i18n.js";

/**
 * US English, as differences from the source text (Australian English) only:
 * `"Abseil": "Rappel"`. A key is a message's English with each hole written
 * `{0}`, `{1}`, … (docs/decisions/0052-user-facing-text-goes-through-one-catalogue-function.md).
 *
 * What is left as the source writes it, and why, is `LEFT_AS_WRITTEN` in
 * `shared/src/i18nCoverage.test.ts`. A unit follows the region and the
 * account, not the language.
 */
export const enUS: Catalogue = {
  // The day forms (dateFormat.ts): the month before the day, the year after a comma.
  "<weekday> <day> <month> <year>": "<weekday>, <month> <day>, <year>",
  "<weekday>, <day> <month> <year>": "<weekday>, <month> <day>, <year>",
  "<weekday> <day> <month>": "<weekday>, <month> <day>",
  "<day> <month> <year>": "<month> <day>, <year>",
  "<day> <month>": "<month> <day>",
  "<day> <fullmonth>": "<fullmonth> <day>",
  "<day> <fullmonth> <year>": "<fullmonth> <day>, <year>",
  "<fullweekday>, <day> <fullmonth> <year>":
    "<fullweekday>, <fullmonth> <day>, <year>",
  "<day2>/<month2>/<year>": "<month2>/<day2>/<year>",
  Sept: "Sep",

  // Words and spellings.
  "A .zip of rasters in {0}, for QGIS or ArcGIS: heights in metres, slope in degrees, and hillshade.":
    "A .zip of rasters in {0}, for QGIS or ArcGIS: heights in meters, slope in degrees, and hillshade.",
  "A box to tick": "A box to check",
  "Abseil count": "Rappel count",
  "A carpark, a campsite, the exit.": "A parking lot, a campsite, the exit.",
  "A suburb is enough.": "A town or neighborhood is enough.",
  "Allow on mobile data": "Allow on cellular data",
  "About land tenure": "About land ownership",
  "Bushland greys with a hint of green, and fog-softened neutrals.":
    "Woodland grays with a hint of green, and fog-softened neutrals.",
  "Can you set up and do an abseil on your own?":
    "Can you set up and do a rappel on your own?",
  "Can't be cancelled at this step": "Can't be canceled at this step",
  "Colour terrain based on how steep it is.":
    "Color terrain based on how steep it is.",
  Colour: "Color",
  "Coloured by steepness": "Colored by steepness",
  "Couldn't change the colour.": "Couldn't change the color.",
  "Couldn't update the colour.": "Couldn't update the color.",
  "Couldn't update track colour.": "Couldn't update track color.",
  "Band {0} colour, taken from the scale":
    "Band {0} color, taken from the scale",
  "Degrees from flat. An easy walk is under 10°, a steep scramble around 30°, and a cliff 45° or more. Each band starts where the one below it ends, so its neighbour follows what you set here.":
    "Degrees from flat. An easy walk is under 10°, a steep scramble around 30°, and a cliff 45° or more. Each band starts where the one below it ends, so its neighbor follows what you set here.",
  "Each area is coloured by how long since it last burnt: darkest within the year, fading out by 10 years. Older fires and ground with no recorded fire have no colour.":
    "Each area is colored by how long since it last burned: darkest within the year, fading out by 10 years. Older fires and ground with no recorded fire have no color.",
  "Each colour shows who holds the land, not whether you may enter it. Crossing private land is up to its owner.":
    "Each color shows who holds the land, not whether you may enter it. Crossing private land is up to its owner.",
  "For example, partner or mum.": "For example, partner or mom.",
  "Hatching marks where your carrier's own model predicts no mobile reception for a phone in your hand outdoors.":
    "Hatching marks where your carrier's own model predicts no cell reception for a phone in your hand outdoors.",
  "How am I going against my friends this season?":
    "How am I doing against my friends this season?",
  "How much canyoning and abseiling people have done.":
    "How much canyoneering and rappelling people have done.",
  "Invite cancelled.": "Invite canceled.",
  "Land tenure": "Land ownership",
  "Land tenure couldn't be loaded — its map file is missing.":
    "Land ownership couldn't be loaded — its map file is missing.",
  "Last burnt": "Last burned",
  "Longest abseil": "Longest rappel",
  "Mapped by NSW National Parks and Wildlife Service: a fire it didn't map, often on private land, has no colour.":
    "Mapped by NSW National Parks and Wildlife Service: a fire it didn't map, often on private land, has no color.",
  "Everyone you know is ticked.": "Everyone you know is checked.",
  "Mobile coverage": "Cell coverage",
  "Modelled rain, past {0} days": "Modeled rain, past {0} days",
  "Need a lift": "Need a ride",
  "No colour": "No color",
  "No GPS signal — the grey arrow is where you last had one.":
    "No GPS signal — the gray arrow is where you last had one.",
  "No mobile reception": "No cell reception",
  Ochre: "Ocher",
  "Pale smooth bark and grey-green leaves, for reading in full sun.":
    "Pale smooth bark and gray-green leaves, for reading in full sun.",
  "Route colour": "Route color",
  "Scale end colour (the steepest band)": "Scale end color (the steepest band)",
  "Scale start colour (the shallowest band)":
    "Scale start color (the shallowest band)",
  "Scrub density for bushbashing": "Scrub density for bushwhacking",
  "Scrub density for bushbashing: denser reads darker. Orange stripes mark ground burnt since the survey, so the scrub there may have changed.":
    "Scrub density for bushwhacking: denser reads darker. Orange stripes mark ground burned since the survey, so the scrub there may have changed.",
  "Show land tenure": "Show land ownership",
  "Sign-in didn't return an account identity, so it was cancelled. Try again.":
    "Sign-in didn't return an account identity, so it was canceled. Try again.",
  "Couldn't clear the previous account's {0} from this phone, so sign-in was cancelled.":
    "Couldn't clear the previous account's {0} from this phone, so sign-in was canceled.",
  "Search for a place to centre the map":
    "Search for a place to center the map",
  "Shallowest colour": "Shallowest color",
  "Steepest colour": "Steepest color",
  "Steepness in degrees from flat. An easy walk is under 10°, a steep scramble around 30°, and a cliff 45° or more. Ground flatter than the first band has no colour.":
    "Steepness in degrees from flat. An easy walk is under 10°, a steep scramble around 30°, and a cliff 45° or more. Ground flatter than the first band has no color.",
  "The sharpened area is deleted from your account, and friends you shared it with lose it too. Map files already made from it stay until they expire; one still waiting to start is cancelled.":
    "The sharpened area is deleted from your account, and friends you shared it with lose it too. Map files already made from it stay until they expire; one still waiting to start is canceled.",
  "This file has too many points to summarise.":
    "This file has too many points to summarize.",
  "This version ({0}) is no longer supported. You can update now over mobile data, or on Wi-Fi later.":
    "This version ({0}) is no longer supported. You can update now over cellular data, or on Wi-Fi later.",
  "This download will use your mobile data.":
    "This download will use your cellular data.",
  "Tick list": "Checklist",
  "Tick only what you don't have.": "Check only what you don't have.",
  "Tick something to add.": "Check something to add.",
  "Tick the box to agree to the updated terms.":
    "Check the box to agree to the updated terms.",
  "Ties share a rank: two people level on most are both first.":
    "Ties share a rank: two people tied on most are both first.",
  "Use mobile data?": "Use cellular data?",
  "Weak GPS signal — your position could be out by hundreds of metres.":
    "Weak GPS signal — your position could be out by hundreds of meters.",
  "What comes out is drawn from {0}, and it may be wrong or out of date. Don't rely on it in place of your own navigation, judgement or rescue planning.":
    "What comes out is drawn from {0}, and it may be wrong or out of date. Don't rely on it in place of your own navigation, judgment or rescue planning.",
  "Who can drive, who needs a lift, and from where.":
    "Who can drive, who needs a ride, and from where.",
  "You cancelled this.": "You canceled this.",
  "You're not on Wi-Fi. Download over mobile data?":
    "You're not on Wi-Fi. Download over cellular data?",
  "Your canyoning trips and offline maps.":
    "Your canyoneering trips and offline maps.",
  "Your private map and trips for canyoning in {0}.":
    "Your private map and trips for canyoneering in {0}.",
  "Your private map and trips for canyoning.":
    "Your private map and trips for canyoneering.",
  "mobile reception": "cell reception",
  "no mobile reception": "no cell reception",
  "# abseils": { one: "# rappel", other: "# rappels" },
  "# metres": { one: "# meter", other: "# meters" },
  "abseil count": "rappel count",
  "longest abseil": "longest rappel",
  colour: "color",
  "A greyed period isn't in this run or has run out.":
    "A grayed period isn't in this run or has run out.",
  "ECMWF's forecast, coloured by what you pick. Drag the bar on the map to move through the week; past rain is the model's estimate of what fell, not a gauge's.":
    "ECMWF's forecast, colored by what you pick. Drag the bar on the map to move through the week; past rain is the model's estimate of what fell, not a gauge's.",
  "{0} in the {1} days before, modelled by Open-Meteo.":
    "{0} in the {1} days before, modeled by Open-Meteo.",
  "{0}, including modelled days": "{0}, including modeled days",
  modelled: "modeled",
};
