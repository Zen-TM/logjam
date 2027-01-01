import { createPortal } from "react-dom";
import { t } from "@logjam/shared";
import { PHONE_LANDSCAPE, useMediaQuery } from "../useIsMobile";
import classes from "./PortraitNotice.module.css";

/** Stands in for all of Logjam Web on a phone held sideways. A browser tab
 *  can't lock its orientation, and the manifest's lock would hold tablets too,
 *  so the page asks. Everything else stays mounted, only unseen: a half-typed form
 *  is still there when the phone turns back. */
export function PortraitNotice() {
  if (!useMediaQuery(PHONE_LANDSCAPE)) return null;
  return createPortal(
    <p role="status" className={classes.notice}>
      {t`Turn your phone upright to use Logjam Web.`}
    </p>,
    document.body,
  );
}
