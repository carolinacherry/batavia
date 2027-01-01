/**
 * The product's name wherever generated text shows it: invitation emails, notification titles, script headers.
 * Renaming the product starts here. UI copy, page titles and LaunchAgent labels spell the name out themselves.
 */
export const PRODUCT_NAME = "Batavia";

/** Where "Made by carolinacherry" links. */
export const SOURCE_URL = "https://github.com/carolinacherry";

/** Where the app's docs links open: the docs on the site, which show the repo's docs/ pages. */
export const DOCS_URL = "https://batavia.dev/docs/";
/** A doc's page there, from its repo path with an optional section: docs/cloudflare.md#the-worker opens #cloudflare/the-worker. */
export const docUrl = (path?: string | null) => {
  const [, page, section] = /^docs\/([\w-]+)\.md(?:#(.+))?$/.exec(path ?? "") ?? [];
  return page ? DOCS_URL + "#" + page + (section ? "/" + section : "") : DOCS_URL;
};
