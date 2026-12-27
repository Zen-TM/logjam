import { Fragment } from "react";
import {
  ACCOUNT_FOOTER_LINKS,
  type AccountFooterLinkId,
  BUG_REPORT_URL,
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
  reportBug: BUG_REPORT_URL,
};

/** The account footer's links, then Source, which only Logjam Web shows. */
function Footer() {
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
          <a
            className={classes.link}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
          </a>
        </Fragment>
      ))}
    </footer>
  );
}

export default Footer;
