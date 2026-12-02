# VioNews image storage: Cloudflare R2 with ImageKit overflow

## Goal
Use Cloudflare R2 first for new article-image uploads and ImageKit as the free-tier overflow, while preserving all current image URLs and the existing 5 MB upload limit.

## Work
- Add an admin-only, server-signed upload flow so storage credentials never reach the browser.
- Keep usage within free allowances: send new uploads to ImageKit as R2 approaches its 10 GB-month allowance, and stop accepting uploads when ImageKit's free storage limit is reached rather than allowing paid overages.
- Use the public image address you select; no existing images will be moved automatically.
- Verify upload, preview, saved article image display, and safe handling when a provider reaches its free limit.

## Required setup and safeguards
- R2 is currently disabled for the connected Cloudflare account. Cloudflare must enable R2 before a bucket or R2 credentials can be created.
- The Cloudflare connection is for account management; a separate bucket-scoped R2 object token is required for uploads.
- ImageKit has no built-in connector here, so its API access must be added securely before overflow uploads can run.
- R2 is free only within its monthly storage and request allowances; ImageKit Free also has finite storage and monthly delivery allowances. No bucket or public access setting will be created until the exact change and billing exposure are approved.

## Technical details
- Use a new private upload-signing endpoint with verified admin sessions; uploaded article images are public-read only after successful upload.
- Track provider and object size for new uploads so free-cap routing is consistent. Keep all existing article URLs untouched.
- Keep private credentials in Lovable Cloud secrets/connectors, never in the browser or source files.
