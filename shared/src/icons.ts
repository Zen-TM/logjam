/**
 * ICONS — one idea, one icon, declared once for both clients.
 *
 * Logjam Web draws Lucide; Logjam GPS draws Feather (a font: fast in long lists,
 * no native dependency) and, ONLY where Feather has nothing that says the idea,
 * MaterialCommunityIcons (`mci:<name>`, already inside `@expo/vector-icons`).
 * Where both sets have the same picture the two values are the same name.
 *
 * Rules the guard tests hold (`frontend/src/ui/icons.test.ts`,
 * `mobile/src/ui/icons.test.ts`, `shared/src/icons.test.ts`):
 * - every value resolves in its client's glyph set;
 * - no two ideas share a glyph on either client (one glyph, one idea);
 * - a trip type's glyph (`TRIP_TYPE_ICON_KEYS`) is not a UI idea's glyph.
 *
 * Screens never import a glyph: they render `<Icon idea="…" />` from the kit.
 * Place types and trip types are their own USER-PICKED vocabularies
 * (`PLACE_TYPE_ICON_KEYS`, `TRIP_TYPE_ICON_KEYS`) and resolve through their own
 * helpers.
 */

/** A Lucide icon's kebab-case name (`circle-check`). Resolved by the web test. */
export type LucideKebabName = string;
/** A Feather glyph name, or `mci:<name>` for MaterialCommunityIcons. */
export type GpsGlyph = string;

export const ICONS = {
  // — verbs: what a control does —
  add: { web: "plus", gps: "plus" },
  addPlace: { web: "map-pin-plus", gps: "mci:map-marker-plus-outline" },
  addTrip: { web: "book-plus", gps: "mci:book-plus-outline" },
  addSaved: { web: "folder-plus", gps: "folder-plus" },
  remove: { web: "minus", gps: "minus" }, // take out of a selection
  close: { web: "x", gps: "x" }, // close a surface, clear a field, cancel a job
  back: { web: "arrow-left", gps: "arrow-left" },
  forward: { web: "arrow-right", gps: "arrow-right" },
  done: { web: "check", gps: "check" }, // done, save, apply
  edit: { web: "pencil", gps: "edit-2" },
  delete: { web: "trash-2", gps: "trash-2" },
  undo: { web: "corner-up-left", gps: "corner-up-left" },
  search: { web: "search", gps: "search" },
  filter: { web: "sliders-vertical", gps: "sliders" }, // sort and filter
  selectAll: { web: "square-check", gps: "check-square" },
  multiSelect: { web: "list-checks", gps: "mci:format-list-checks" },
  copy: { web: "copy", gps: "copy" }, // copy, save a copy
  moveCopy: { web: "archive", gps: "archive" }, // save a copy and remove the original
  send: { web: "send", gps: "send" },
  shareFriend: { web: "share-2", gps: "share-2" },
  unshare: { web: "user-x", gps: "user-x" }, // the owner stops sharing
  removeFriend: { web: "user-minus", gps: "user-minus" }, // end a friendship, drop someone from a plan
  export: { web: "share", gps: "share" }, // write a new file
  download: { web: "download", gps: "download" }, // stored bytes
  saveOffline: { web: "cloud-download", gps: "download-cloud" },
  upload: { web: "upload", gps: "upload" }, // import or upload a file
  link: { web: "link", gps: "link" },
  unlink: { web: "link-2-off", gps: "mci:link-off" },
  openExternal: { web: "external-link", gps: "external-link" },
  show: { web: "eye", gps: "eye" }, // show or hide a thing, a password as typed included
  hide: { web: "eye-off", gps: "eye-off" },
  refresh: { web: "refresh-cw", gps: "refresh-cw" },
  retry: { web: "rotate-ccw", gps: "rotate-ccw" },
  merge: { web: "git-merge", gps: "git-merge" },
  replace: { web: "repeat", gps: "repeat" },
  reverse: { web: "arrow-left-right", gps: "mci:swap-horizontal" },
  draw: { web: "pen-tool", gps: "pen-tool" },
  measure: { web: "ruler", gps: "mci:ruler" },
  pickArea: { web: "square-dashed", gps: "mci:selection" },
  scan: { web: "scan", gps: "maximize" },
  zoomIn: { web: "zoom-in", gps: "zoom-in" },
  zoomOut: { web: "zoom-out", gps: "zoom-out" },
  navigateTo: { web: "navigation", gps: "navigation" },
  locate: { web: "locate-fixed", gps: "crosshair" },
  following: { web: "locate", gps: "mci:crosshairs-gps" },
  compass: { web: "compass", gps: "compass" },
  northUp: { web: "arrow-up", gps: "arrow-up" },
  play: { web: "play", gps: "play" },
  pause: { web: "pause", gps: "pause" },
  signIn: { web: "log-in", gps: "log-in" },
  signOut: { web: "log-out", gps: "log-out" },
  accept: { web: "user-check", gps: "user-check" },
  ignore: { web: "circle-x", gps: "x-circle" }, // decline an offer
  addFriend: { web: "user-plus", gps: "user-plus" },
  loading: { web: "loader", gps: "loader" },
  dragHandle: { web: "grip-vertical", gps: "mci:drag-vertical" },
  archive: { web: "inbox", gps: "inbox" }, // archive a plan, bring it back: a tray, not moveCopy's box
  leave: { web: "door-open", gps: "mci:exit-run" }, // leave a plan
  print: { web: "printer", gps: "printer" },

  // — structure: where the user is, and how it opens —
  disclosure: { web: "chevron-right", gps: "chevron-right" }, // opens a sub-view
  scrollBack: { web: "chevrons-left", gps: "chevrons-left" }, // a row of cards, a page back
  scrollOn: { web: "chevrons-right", gps: "chevrons-right" }, // ...a page on
  earlier: { web: "step-back", gps: "skip-back" }, // a step back in time (the weather map)
  later: { web: "step-forward", gps: "skip-forward" }, // ...a step on
  expand: { web: "chevron-down", gps: "chevron-down" },
  collapse: { web: "chevron-up", gps: "chevron-up" },
  overflow: { web: "ellipsis-vertical", gps: "more-vertical" }, // a thing's verbs
  moreTab: { web: "ellipsis", gps: "more-horizontal" },

  // — states and feedback —
  success: { web: "circle-check", gps: "check-circle" }, // ok, done, chosen
  unselected: { web: "circle", gps: "circle" },
  warning: { web: "triangle-alert", gps: "alert-triangle" }, // problem, warning, error
  info: { web: "info", gps: "info" },
  help: { web: "circle-help", gps: "help-circle" },
  pending: { web: "clock", gps: "clock" },
  recent: { web: "history", gps: "mci:history" }, // a recent search
  offline: { web: "cloud-off", gps: "cloud-off" },
  sync: { web: "cloud", gps: "cloud" },
  uploading: { web: "cloud-upload", gps: "upload-cloud" },
  missingMedia: { web: "image-off", gps: "mci:image-off-outline" },
  favourite: { web: "star", gps: "star" },
  private: { web: "lock", gps: "lock" },

  // — things: what a row or tile is —
  map: { web: "map", gps: "map" }, // a map, the Maps tab, show on map
  region: { web: "globe", gps: "globe" }, // where someone canyons (regions.ts)
  place: { web: "map-pin", gps: "map-pin" },
  gauge: { web: "droplets", gps: "mci:water-outline" }, // a river gauge
  mgaGrid: { web: "grid-3x3", gps: "grid" }, // the map grid overlay
  trip: { web: "book-open", gps: "book-open" },
  plan: { web: "clipboard-list", gps: "clipboard" }, // a trip plan, the Plans page
  form: { web: "text-cursor-input", gps: "mci:form-textbox" }, // a plan's form: a field to fill, not plan's clipboard or multiSelect's list
  saved: { web: "folder", gps: "folder" }, // Saved: everything kept on this phone
  route: { web: "route", gps: "mci:map-marker-path" },
  track: { web: "activity", gps: "activity" },
  waypoint: { web: "git-commit", gps: "git-commit" },
  importedFile: { web: "file-plus", gps: "file-plus" },
  geoPdf: { web: "file-text", gps: "file-text" },
  lidar: { web: "mountain", gps: "mci:image-filter-hdr-outline" },
  layers: { web: "layers", gps: "layers" }, // the layer picker
  template: { web: "layout-template", gps: "layout" },
  notes: { web: "align-left", gps: "align-left" },
  stats: { web: "chart-no-axes-column", gps: "bar-chart-2" },
  friends: { web: "users", gps: "users" },
  leaderboard: { web: "award", gps: "award" }, // the friends leaderboard, a medal
  account: { web: "circle-user", gps: "user" },
  notifications: { web: "bell", gps: "bell" },
  settings: { web: "settings", gps: "settings" },
  email: { web: "mail", gps: "mail" },
  tag: { web: "tag", gps: "tag" },
  date: { web: "calendar", gps: "calendar" },
  photo: { web: "image", gps: "image" },
  camera: { web: "camera", gps: "camera" },
  video: { web: "video", gps: "video" },
  attachment: { web: "paperclip", gps: "paperclip" },
  flag: { web: "flag", gps: "flag" },
  report: { web: "octagon-alert", gps: "alert-octagon" }, // tell us about a person or what they shared
  block: { web: "ban", gps: "slash" }, // stop a person seeing or reaching you
  device: { web: "hard-drive", gps: "hard-drive" }, // local storage
  phone: { web: "smartphone", gps: "smartphone" },
  typography: { web: "type", gps: "type" },
  colour: { web: "palette", gps: "mci:palette-outline" },
  sensors: { web: "cpu", gps: "cpu" },
  elevation: { web: "trending-up", gps: "trending-up" },
  scaleBar: { web: "ruler-dimension-line", gps: "mci:arrow-expand-horizontal" },
  weather: { web: "umbrella", gps: "umbrella" }, // the forecast for a spot
  weatherMap: { web: "cloud-sun-rain", gps: "mci:weather-partly-rainy" }, // the weather over a region, on the map

  // — weather: one per `WEATHER_CONDITIONS` entry. Feather's plain cloud is
  // already sync's and its sun a trip type's, so those draw MaterialCommunityIcons' —
  weatherClear: { web: "sun-medium", gps: "mci:weather-sunny" }, // "sun" is bushwalking's
  weatherPartCloud: { web: "cloud-sun", gps: "mci:weather-partly-cloudy" },
  weatherCloud: { web: "cloudy", gps: "mci:weather-cloudy" },
  weatherFog: { web: "cloud-fog", gps: "mci:weather-fog" },
  weatherDrizzle: { web: "cloud-drizzle", gps: "cloud-drizzle" },
  weatherRain: { web: "cloud-rain", gps: "cloud-rain" },
  weatherStorm: { web: "cloud-lightning", gps: "cloud-lightning" },
  weatherSnow: { web: "cloud-snow", gps: "cloud-snow" },
} as const satisfies Record<string, { web: LucideKebabName; gps: GpsGlyph }>;

export type IconIdea = keyof typeof ICONS;
