# Playpause System

The ultimate goal is to deliver a fully functional, maintainable, internet-accessible business management system with persistent data storage, reliable cross-device synchronization, configurable pricing, membership management, intelligent menu importing, and the original visual identity preserved.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://playpause-system.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/0be96235-167e-445c-9bbb-731cb88b37dc).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

### Production preview

To preview the Cloudflare worker build locally, build first and then start the
generated worker with Wrangler:

```sh
npm run build
npm run preview
```
