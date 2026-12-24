/**
 * The GitHub repository that builds, signs and publishes these packages.
 *
 * Renamed from zts212653/clowder-ai-plugins on 2026-12-23; that name belongs to
 * the community v2 plugins. A version published before then keeps the former
 * name in its package.json, npm provenance and catalog row: those bytes are
 * immutable, and it is where they were built.
 */
export const REPOSITORY = 'zts212653/cat-cafe-plugins';
export const FORMER_REPOSITORY = 'zts212653/clowder-ai-plugins';
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`;

/** npm rejects provenance unless repository.url names the building repository. */
export const PACKAGE_REPOSITORY_URL = `${REPOSITORY_URL}.git`;
