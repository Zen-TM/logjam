import { Fragment } from "react";
import {
  ACCOUNT_FOOTER_LINKS,
  type AccountFooterLinkId,
  BUG_REPORT_MAILTO,
  DOCS_URL,
  SOURCE_URL,
  t,
} from "@logjam/shared";

import classes from "./Footer.module.css";

// Typed by id, so a link added to the Account contract has to be given a
// destination here, as Logjam GPS's LegalLinks does.
const HREFS: Record<AccountFooterLinkId, string> = {
  help: DOCS_URL,
  terms: "/tos.html",
  privacy: "/privacy.html",
  reportBug: BUG_REPORT_MAILTO,
};

/**
 * The account footer's links, then Source, which only Logjam Web shows. Report
 * a bug opens the form where there is someone signed in to send it
 * (`onReportBug`), and an email where there isn't.
 */
function Footer({ onReportBug }: { onReportBug?: () => void }) {
  const links = [
    ...ACCOUNT_FOOTER_LINKS.map(({ id, label }) => ({
      href: HREFS[id],
      label,
    })),
    { href: SOURCE_URL, label: t`Source` },
  ];
  return (
    <footer className={classes.footer}>
      {links.map(({ href, label }, i) => (
        <Fragment key={href}>
          {i > 0 && (
            <span className={classes.sep} aria-hidden="true">
              ·
            </span>
          )}
          {href === BUG_REPORT_MAILTO && onReportBug ? (
            <button
              type="button"
              className={`${classes.textButton} ${classes.link}`}
              onClick={onReportBug}
            >
              {label}
            </button>
          ) : (
            <a
              className={classes.link}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {label}
            </a>
          )}
        </Fragment>
      ))}
    </footer>
  );
}

export default Footer;
