# Roadmap

- [x] Enable leaked-password checks and restrict settings access to administrators and internal services.
- [ ] Enable Cloudflare R2, then create the approved public `vionews-article-images` bucket and use the selected `r2.dev` address; R2 credentials are still required.
- [ ] Route new article image uploads to R2 while preserving existing image URLs.
- [ ] Add ImageKit as the overflow destination when R2 approaches its free-storage allowance; request its credentials if needed.
- [ ] Verify image uploads, image display, fallback behavior, and project health.
