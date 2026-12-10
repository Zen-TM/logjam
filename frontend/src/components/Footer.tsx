import { BUG_REPORT_URL, DOCS_URL, SOURCE_URL, t } from "@logjam/shared";

import classes from "./Footer.module.css";

function Footer() {
  return (
    <footer className={classes.footer}>
      <a
        className={classes.link}
        href={DOCS_URL}
        target="_blank"
        rel="noopener noreferrer"
      >{t`Help`}</a>
      <span className={classes.sep} aria-hidden="true">
        ·
      </span>
      <a
        className={classes.link}
        href="/tos.html"
        target="_blank"
        rel="noopener noreferrer"
      >{t`Terms`}</a>
      <span className={classes.sep} aria-hidden="true">
        ·
      </span>
      <a
        className={classes.link}
        href="/privacy.html"
        target="_blank"
        rel="noopener noreferrer"
      >{t`Privacy`}</a>
      <span className={classes.sep} aria-hidden="true">
        ·
      </span>
      <a
        className={classes.link}
        href={SOURCE_URL}
        target="_blank"
        rel="noopener noreferrer"
      >{t`Source`}</a>
      <span className={classes.sep} aria-hidden="true">
        ·
      </span>
      <a
        className={classes.link}
        href={BUG_REPORT_URL}
        target="_blank"
        rel="noopener noreferrer"
      >{t`Report a bug`}</a>
    </footer>
  );
}

export default Footer;
