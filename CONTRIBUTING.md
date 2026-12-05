# Contributing to Permitswap SDK

Thank you for your interest in contributing! This guide will help you get started.

## Getting Started

1. Fork and clone the repository:
```bash
git clone https://github.com/<your-username>/permitswap-sdk.git
cd permitswap-sdk
pnpm install
```

Node 20 or newer is required.

## Development Scripts

- `pnpm build` - Build the SDK
- `pnpm typecheck` - Check TypeScript types
- `pnpm test` - Run unit tests (no network required)
- `pnpm e2e` - Run end-to-end tests on testnet (requires contract wasm from permitswap-contracts)

## Project Structure

- `src/` - Source code
- `test/` - Unit tests that mirror source files
- `test/fixtures/contract-math.json` - Test data replayed by math tests

## Writing Tests

- Tests live in `test/` and mirror the source file structure
- Unit tests should run without network access
- New public functions must be exported from `src/index.ts`
- Each new public function needs a unit test

## Commit Style

Use conventional commits with short, descriptive subjects:
- `feat: add pool creation`
- `fix: correct quote calculation`
- `docs: update README`

## Before Submitting a Pull Request

1. Run checks:
```bash
pnpm typecheck && pnpm test
```

2. Ensure your changes are tested

3. Link the issue with `Closes #<issue number>`

## Pull Request Guidelines

- Describe what changed and why
- Include test coverage for new features
- Ensure all checks pass
- Keep commits focused and atomic
