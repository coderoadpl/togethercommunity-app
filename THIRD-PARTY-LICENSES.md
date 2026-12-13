# Third-party licenses

This list covers every production and development dependency recorded in
`app/pnpm-lock.yaml`. From `app/`, regenerate it with
`pnpm run licenses:generate`.

Apache-2.0 §4(d) requires distributors of derivative works to preserve
applicable attribution notices from dependency `NOTICE` files. When
distributing Together, review installed Apache-2.0 dependencies and reproduce
their applicable notices in the distribution.

## Project-level notices

### Lucide SVG icons

The account interface includes selected Lucide 0.468.0 SVG icons under ISC,
with Feather-derived icons under MIT. The complete notices are distributed in
[app/apps/web/public/licenses/lucide.txt](app/apps/web/public/licenses/lucide.txt).
Source: https://github.com/lucide-icons/lucide/tree/0.468.0/icons.

**Foundation files synchronized from
[coderoadpl/agentproofarch](https://github.com/coderoadpl/agentproofarch)** are
included under the MIT license, © 2026 Mateusz Choma. `FOUNDATION.md` lists the
synchronized paths: `app/eslint.config.js`, `app/eslint-plugin-together/`,
`app/.dependency-cruiser.cjs`, `app/tsconfig*.json`, the `app/package.json`
gate scripts, `app/scripts/doc-lint.ts`, `app/scripts/smoke*.ts`,
`app/config-regression/`, `.github/workflows/`, and the agent instruction
files. The MIT license requires that its permission notice travel with every
copy, so it is reproduced in full here.

MIT License

Copyright (c) 2026 Mateusz Choma

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

**Bundled fonts (OFL-1.1).** The web client ships six font families installed
as `@fontsource` packages and imported in `app/apps/web/src/main.tsx`. They are
licensed under the [SIL Open Font License 1.1](https://openfontlicense.org/),
whose copyright notice and license text must accompany every copy of the font
files; each package carries the full license in its `LICENSE` file under
`app/node_modules/@fontsource/`. Inter and Poppins subsets are additionally
served to the server-rendered public pages from `app/apps/web/public/fonts/`,
where the same license text ships as `OFL-Inter.txt` and `OFL-Poppins.txt`.

- Fraunces — Copyright 2020 The Fraunces Project Authors
  ([undercasetype/Fraunces](https://github.com/undercasetype/Fraunces))
- Inter — Copyright 2016 The Inter Project Authors
  ([rsms/inter](https://github.com/rsms/inter))
- JetBrains Mono — Copyright 2020 The JetBrains Mono Project Authors
  ([JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono))
- Manrope — Copyright 2019 The Manrope Project Authors
  ([sharanda/manrope](https://github.com/sharanda/manrope))
- Poppins — Copyright 2020 The Poppins Project Authors
  ([itfoundry/Poppins](https://github.com/itfoundry/Poppins))
- Space Grotesk — Copyright 2020 The Space Grotesk Project Authors
  ([floriankarsten/space-grotesk](https://github.com/floriankarsten/space-grotesk))

The Together logo wordmarks contain letterforms of Poppins (Indian Type Foundry), used under the SIL Open Font License 1.1, converted to outlines; no font software is distributed.

**sharp / libvips.** Avatar image processing uses sharp, which installs
prebuilt libvips binaries (`@img/sharp-libvips-*`, LGPL-3.0-or-later). They are
platform-specific shared libraries installed under `node_modules` alongside
sharp and loaded by it at runtime through dynamic linking. The LGPL-3.0
obligations are satisfied by that dynamic linking together with upstream
source availability, documented at
[sharp.pixelplumbing.com](https://sharp.pixelplumbing.com/). libvips is the one
copyleft entry in the dependency policy; the full machine-checked exception
registry — fonts, datasets, permissive MIT variants and these prebuilds — lives
in `app/scripts/license-lint.ts`.

**Backup image / system libraries (proposed).**
[The backup jobs record](app/docs/decisions/2026-12-13-backup-jobs.md) proposes
an exception for the closed list of Debian system libraries under GPL and LGPL
terms that it names, loaded as unmodified, separately packaged shared libraries.
Only the repository owner's personal approving review on PR #640 for the exact
proposed head commit can approve it; that same head must pass the applicable
repository merge gates. Before a change that adds this image merges, the
approved SHA, review link and date must be recorded in `app/CLAUDE.md`.
Approval does not carry over to another head. Until that record exists, the
licensing rule applies without exception and no such image may be added.
The record holds the full scope and conditions, including copyright notices,
licence texts, exact source versions, source availability for as long as the
image is offered, and no library code copied into the application. Any other
copyleft dependency, including any AGPL library, needs a new dated decision.

The image recipe on this branch specifies the following runtime inventory;
this is not an approval or an expansion of the proposed exception.
The shared libraries come from `libc6`, `libcom-err2`, `libffi8`, `libgcc-s1`,
`libgmp10`, `libgnutls30`, `libgssapi-krb5-2`, `libhogweed6`, `libidn2-0`,
`libk5crypto3`, `libkeyutils1`, `libkrb5-3`, `libkrb5support0`,
`libldap-2.5-0`, `liblz4-1`, `libnettle8`, `libp11-kit0`, `libpq5`,
`libreadline8`, `libsasl2-2`, `libssl3`, `libstdc++6`, `libtasn1-6`,
`libtinfo6`, `libunistring2`, `libzstd1` and `zlib1g`. `libzstd1` is dual licensed
(BSD-3-Clause OR GPL-2.0-only); this image uses its BSD option and preserves
its MIT component notices. `base-files` contributes only licence texts;
`ca-certificates` contributes only the certificate bundle (Mozilla certificate
data, MPL-2.0). `postgresql-client-17` supplies `psql` and `pg_dump`. Package
copyright notices are in `/usr/share/licenses/<package>` and referenced standard
licence texts in `/usr/share/common-licenses`. Exact binary and source versions
are in `/usr/share/licenses/PACKAGES.tsv`; exact-version source download
directions are in `/usr/share/licenses/SOURCES.tsv` and
`/usr/share/licenses/NOTICE`. Node.js and age notices are in
`/usr/share/licenses/node` and `/usr/share/licenses/age`; Go standard library
and age non-test module licence texts and copyright notices, with exact versions
and source URLs, are in `/usr/share/licenses/age-go-modules`. Bundled npm licence
texts and attribution notices are in
`/usr/share/licenses/runner/THIRD-PARTY-NOTICES.txt`.

**`app/adapters/invoicing/xsd/`** holds the official FA(3) schemas published by
the Polish Ministry of Finance (podatki.gov.pl, KSeF FA(3) schema). They are
public administrative documents, redistributed unmodified for validation so
invoices can be checked locally.

## npm dependencies

- [@adobe/css-tools@4.5.0](https://github.com/adobe/css-tools#readme) - MIT
- [@asamuzakjp/css-color@5.1.11](https://github.com/asamuzaK/cssColor#readme) - MIT
- [@asamuzakjp/dom-selector@7.1.1](https://github.com/asamuzaK/domSelector#readme) - MIT
- [@asamuzakjp/generational-cache@1.0.1](https://github.com/asamuzaK/generationalCache) - MIT
- [@asamuzakjp/nwsapi@2.3.9](http://javascript.nwbox.com/nwsapi/) - MIT
- [@aws-sdk/checksums@3.1002.9](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/checksums) - Apache-2.0
- [@aws-sdk/client-s3@3.1095.0](https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-s3) - Apache-2.0
- [@aws-sdk/client-ses@3.1095.0](https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-ses) - Apache-2.0
- [@aws-sdk/client-sns@3.1095.0](https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-sns) - Apache-2.0
- [@aws-sdk/core@3.977.1](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/core) - Apache-2.0
- [@aws-sdk/core@3.981.4](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/core) - Apache-2.0
- [@aws-sdk/credential-provider-env@3.972.61](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-env) - Apache-2.0
- [@aws-sdk/credential-provider-http@3.972.63](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-http) - Apache-2.0
- [@aws-sdk/credential-provider-ini@3.973.6](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-ini) - Apache-2.0
- [@aws-sdk/credential-provider-login@3.972.68](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-login) - Apache-2.0
- [@aws-sdk/credential-provider-node@3.972.72](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-node) - Apache-2.0
- [@aws-sdk/credential-provider-process@3.972.61](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-process) - Apache-2.0
- [@aws-sdk/credential-provider-sso@3.973.5](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-sso) - Apache-2.0
- [@aws-sdk/credential-provider-web-identity@3.972.67](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/credential-provider-web-identity) - Apache-2.0
- [@aws-sdk/middleware-sdk-s3@3.972.94](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/middleware-sdk-s3) - Apache-2.0
- [@aws-sdk/nested-clients@3.997.35](https://github.com/aws/aws-sdk-js-v3/tree/main/packages/nested-clients) - Apache-2.0
- [@aws-sdk/signature-v4-multi-region@3.996.42](https://github.com/aws/aws-sdk-js-v3/tree/main/packages/signature-v4-multi-region) - Apache-2.0
- [@aws-sdk/signature-v4-multi-region@3.996.53](https://github.com/aws/aws-sdk-js-v3/tree/main/packages/signature-v4-multi-region) - Apache-2.0
- [@aws-sdk/token-providers@3.1095.0](https://github.com/aws/aws-sdk-js-v3/tree/main/packages/token-providers) - Apache-2.0
- [@aws-sdk/types@3.974.2](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/types) - Apache-2.0
- [@aws-sdk/types@3.975.2](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/types) - Apache-2.0
- [@aws-sdk/xml-builder@3.972.37](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/xml-builder) - Apache-2.0
- [@aws-sdk/xml-builder@3.972.45](https://github.com/aws/aws-sdk-js-v3/tree/main/packages-internal/xml-builder) - Apache-2.0
- [@aws/lambda-invoke-store@0.3.0](https://github.com/awslabs/aws-lambda-invoke-store) - Apache-2.0
- [@babel/code-frame@7.29.7](https://babel.dev/docs/en/next/babel-code-frame) - MIT
- [@babel/compat-data@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/core@7.29.7](https://babel.dev/docs/en/next/babel-core) - MIT
- [@babel/generator@7.29.7](https://babel.dev/docs/en/next/babel-generator) - MIT
- [@babel/helper-annotate-as-pure@7.29.7](https://babel.dev/docs/en/next/babel-helper-annotate-as-pure) - MIT
- [@babel/helper-compilation-targets@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helper-create-class-features-plugin@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helper-globals@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helper-member-expression-to-functions@7.29.7](https://babel.dev/docs/en/next/babel-helper-member-expression-to-functions) - MIT
- [@babel/helper-module-imports@7.29.7](https://babel.dev/docs/en/next/babel-helper-module-imports) - MIT
- [@babel/helper-module-transforms@7.29.7](https://babel.dev/docs/en/next/babel-helper-module-transforms) - MIT
- [@babel/helper-optimise-call-expression@7.29.7](https://babel.dev/docs/en/next/babel-helper-optimise-call-expression) - MIT
- [@babel/helper-plugin-utils@7.29.7](https://babel.dev/docs/en/next/babel-helper-plugin-utils) - MIT
- [@babel/helper-replace-supers@7.29.7](https://babel.dev/docs/en/next/babel-helper-replace-supers) - MIT
- [@babel/helper-skip-transparent-expression-wrappers@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helper-string-parser@7.29.7](https://babel.dev/docs/en/next/babel-helper-string-parser) - MIT
- [@babel/helper-validator-identifier@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helper-validator-option@7.29.7](https://github.com/babel/babel#readme) - MIT
- [@babel/helpers@7.29.7](https://babel.dev/docs/en/next/babel-helpers) - MIT
- [@babel/parser@7.29.7](https://babel.dev/docs/en/next/babel-parser) - MIT
- [@babel/plugin-proposal-private-methods@7.18.6](https://babel.dev/docs/en/next/babel-plugin-proposal-private-methods) - MIT
- [@babel/plugin-transform-react-jsx-self@7.29.7](https://babel.dev/docs/en/next/babel-plugin-transform-react-jsx-self) - MIT
- [@babel/plugin-transform-react-jsx-source@7.29.7](https://babel.dev/docs/en/next/babel-plugin-transform-react-jsx-source) - MIT
- [@babel/runtime@7.29.7](https://babel.dev/docs/en/next/babel-runtime) - MIT
- [@babel/template@7.29.7](https://babel.dev/docs/en/next/babel-template) - MIT
- [@babel/traverse@7.29.7](https://babel.dev/docs/en/next/babel-traverse) - MIT
- [@babel/types@7.29.7](https://babel.dev/docs/en/next/babel-types) - MIT
- [@base-ui/utils@0.4.0](https://github.com/mui/base-ui#readme) - MIT
- [@bcoe/v8-coverage@1.0.2](https://github.com/bcoe/v8-coverage#readme) - MIT
- [@better-auth/core@1.7.28](https://www.better-auth.com) - MIT
- [@better-auth/drizzle-adapter@1.7.28](https://www.better-auth.com/docs/adapters/drizzle) - MIT
- [@better-auth/kysely-adapter@1.7.28](https://www.better-auth.com/docs/adapters/kysely) - MIT
- [@better-auth/memory-adapter@1.7.28](https://www.better-auth.com) - MIT
- [@better-auth/mongo-adapter@1.7.28](https://www.better-auth.com/docs/adapters/mongodb) - MIT
- [@better-auth/passkey@1.7.28](https://www.better-auth.com/docs/plugins/passkey) - MIT
- [@better-auth/prisma-adapter@1.7.28](https://www.better-auth.com/docs/adapters/prisma) - MIT
- [@better-auth/telemetry@1.7.28](https://www.better-auth.com) - MIT
- [@better-auth/utils@0.5.1](https://github.com/better-auth/utils#readme) - MIT
- [@better-fetch/fetch@1.3.3](https://github.com/better-auth/better-fetch#readme) - MIT
- [@boundaries/elements@1.2.0](https://github.com/javierbrea/eslint-plugin-boundaries#readme) - MIT
- [@bramus/specificity@2.4.2](https://github.com/bramus/specificity#readme) - MIT
- [@csstools/color-helpers@6.1.0](https://github.com/csstools/postcss-plugins/tree/main/packages/color-helpers#readme) - MIT-0
- [@csstools/css-calc@3.2.1](https://github.com/csstools/postcss-plugins/tree/main/packages/css-calc#readme) - MIT
- [@csstools/css-color-parser@4.1.9](https://github.com/csstools/postcss-plugins/tree/main/packages/css-color-parser#readme) - MIT
- [@csstools/css-parser-algorithms@4.0.0](https://github.com/csstools/postcss-plugins/tree/main/packages/css-parser-algorithms#readme) - MIT
- [@csstools/css-syntax-patches-for-csstree@1.1.6](https://github.com/csstools/postcss-plugins/tree/main/packages/css-syntax-patches-for-csstree#readme) - MIT-0
- [@csstools/css-tokenizer@4.0.0](https://github.com/csstools/postcss-plugins/tree/main/packages/css-tokenizer#readme) - MIT
- [@drizzle-team/brocli@0.10.2](https://github.com/drizzle-team/brocli) - Apache-2.0
- [@emnapi/core@1.10.0](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/core@1.11.2](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/core@1.9.2](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/runtime@1.10.0](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/runtime@1.11.2](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/runtime@1.11.3](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/runtime@1.9.2](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/wasi-threads@1.2.1](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emnapi/wasi-threads@1.2.2](https://github.com/toyobayashi/emnapi#readme) - MIT
- [@emotion/babel-plugin@11.13.5](https://emotion.sh) - MIT
- [@emotion/cache@11.14.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/hash@0.9.2](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/is-prop-valid@1.4.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/memoize@0.9.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/react@11.14.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/serialize@1.3.3](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/sheet@1.4.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/styled@11.14.1](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/unitless@0.10.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/use-insertion-effect-with-fallbacks@1.2.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/utils@1.4.2](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@emotion/weak-memoize@0.4.0](https://github.com/emotion-js/emotion/tree/main#readme) - MIT
- [@esbuild-kit/core-utils@3.3.2](https://github.com/esbuild-kit/core-utils#readme) - MIT
- [@esbuild-kit/esm-loader@2.6.5](https://github.com/esbuild-kit/esm-loader#readme) - MIT
- [@esbuild/aix-ppc64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/aix-ppc64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/android-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-arm64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/darwin-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-arm64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/freebsd-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ia32@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ia32@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ia32@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-loong64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-loong64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-loong64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-mips64el@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-mips64el@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-mips64el@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ppc64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ppc64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-ppc64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-riscv64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-riscv64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-riscv64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-s390x@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-s390x@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-s390x@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/linux-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/netbsd-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/netbsd-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/netbsd-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/netbsd-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/netbsd-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openbsd-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openbsd-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openbsd-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openbsd-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openbsd-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openharmony-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/openharmony-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/sunos-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/sunos-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/sunos-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-arm64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-arm64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-arm64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-ia32@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-ia32@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-ia32@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-x64@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-x64@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [@esbuild/win32-x64@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [@eslint-community/eslint-utils@4.10.1](https://github.com/eslint-community/eslint-utils#readme) - MIT
- [@eslint-community/eslint-utils@4.9.1](https://github.com/eslint-community/eslint-utils#readme) - MIT
- [@eslint-community/regexpp@4.12.2](https://github.com/eslint-community/regexpp#readme) - MIT
- [@eslint/config-array@0.21.2](https://github.com/eslint/rewrite/tree/main/packages/config-array#readme) - Apache-2.0
- [@eslint/config-helpers@0.4.2](https://github.com/eslint/rewrite/tree/main/packages/config-helpers#readme) - Apache-2.0
- [@eslint/core@0.17.0](https://github.com/eslint/rewrite/tree/main/packages/core#readme) - Apache-2.0
- [@eslint/eslintrc@3.3.5](https://github.com/eslint/eslintrc#readme) - MIT
- [@eslint/js@9.39.4](https://eslint.org) - MIT
- [@eslint/js@9.39.5](https://eslint.org) - MIT
- [@eslint/object-schema@2.1.7](https://github.com/eslint/rewrite/tree/main/packages/object-schema#readme) - Apache-2.0
- [@eslint/plugin-kit@0.4.1](https://github.com/eslint/rewrite/tree/main/packages/plugin-kit#readme) - Apache-2.0
- [@exodus/bytes@1.15.1](https://github.com/ExodusOSS/bytes) - MIT
- [@floating-ui/core@1.8.0](https://floating-ui.com) - MIT
- [@floating-ui/dom@1.8.0](https://floating-ui.com) - MIT
- [@floating-ui/utils@0.2.12](https://floating-ui.com) - MIT
- [@fontsource/fraunces@5.3.0](https://fontsource.org/fonts/fraunces) - OFL-1.1
- [@fontsource/inter@5.3.0](https://fontsource.org/fonts/inter) - OFL-1.1
- [@fontsource/jetbrains-mono@5.3.0](https://fontsource.org/fonts/jetbrains-mono) - OFL-1.1
- [@fontsource/manrope@5.3.0](https://fontsource.org/fonts/manrope) - OFL-1.1
- [@fontsource/poppins@5.3.0](https://fontsource.org/fonts/poppins) - OFL-1.1
- [@fontsource/space-grotesk@5.3.0](https://fontsource.org/fonts/space-grotesk) - OFL-1.1
- [@hexagon/base64@1.1.28](https://base64.56k.guru) - MIT
- [@hono/node-server@2.1.6](https://github.com/honojs/node-server) - MIT
- [@humanfs/core@0.19.2](https://github.com/humanwhocodes/humanfs#readme) - Apache-2.0
- [@humanfs/node@0.16.8](https://github.com/humanwhocodes/humanfs#readme) - Apache-2.0
- [@humanfs/types@0.15.0](https://github.com/humanwhocodes/humanfs#readme) - Apache-2.0
- [@humanwhocodes/module-importer@1.0.1](https://github.com/humanwhocodes/module-importer#readme) - Apache-2.0
- [@humanwhocodes/retry@0.4.3](https://github.com/humanwhocodes/retry#readme) - Apache-2.0
- [@img/colour@1.1.0](https://github.com/lovell/colour#readme) - MIT
- [@img/sharp-darwin-arm64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-darwin-x64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-freebsd-wasm32@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-libvips-darwin-arm64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-darwin-x64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-arm@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-arm64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-ppc64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-riscv64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-s390x@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linux-x64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linuxmusl-arm64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-libvips-linuxmusl-x64@1.3.4](https://sharp.pixelplumbing.com) - LGPL-3.0-or-later
- [@img/sharp-linux-arm@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linux-arm64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linux-ppc64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linux-riscv64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linux-s390x@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linux-x64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linuxmusl-arm64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-linuxmusl-x64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-wasm32@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0 AND LGPL-3.0-or-later AND MIT
- [@img/sharp-webcontainers-wasm32@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [@img/sharp-win32-arm64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0 AND LGPL-3.0-or-later
- [@img/sharp-win32-ia32@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0 AND LGPL-3.0-or-later
- [@img/sharp-win32-x64@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0 AND LGPL-3.0-or-later
- [@inquirer/ansi@2.0.7](https://github.com/SBoudrias/Inquirer.js/blob/main/packages/ansi/README.md) - MIT
- [@inquirer/confirm@6.1.1](https://github.com/SBoudrias/Inquirer.js/blob/main/packages/confirm/README.md) - MIT
- [@inquirer/core@11.2.1](https://github.com/SBoudrias/Inquirer.js/blob/main/packages/core/README.md) - MIT
- [@inquirer/figures@2.0.7](https://github.com/SBoudrias/Inquirer.js#readme) - MIT
- [@inquirer/type@4.0.7](https://github.com/SBoudrias/Inquirer.js#readme) - MIT
- [@joshwooding/vite-plugin-react-docgen-typescript@0.7.0](https://github.com/joshwooding/vite-plugin-react-docgen-typescript#readme) - MIT
- [@jridgewell/gen-mapping@0.3.13](https://github.com/jridgewell/sourcemaps/tree/main/packages/gen-mapping) - MIT
- [@jridgewell/remapping@2.3.5](https://github.com/jridgewell/sourcemaps/tree/main/packages/remapping) - MIT
- [@jridgewell/resolve-uri@3.1.2](https://github.com/jridgewell/resolve-uri#readme) - MIT
- [@jridgewell/sourcemap-codec@1.5.5](https://github.com/jridgewell/sourcemaps/tree/main/packages/sourcemap-codec) - MIT
- [@jridgewell/trace-mapping@0.3.31](https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping) - MIT
- [@leichtgewicht/ip-codec@2.0.5](https://github.com/martinheidegger/ip-codec#readme) - MIT
- [@levischuck/tiny-cbor@0.2.11](https://github.com/levischuck/tiny-cbor#readme) - MIT
- [@mongodb-js/saslprep@1.6.3](https://github.com/mongodb-js/devtools-shared/tree/main/packages/saslprep) - MIT
- [@mswjs/interceptors@0.41.9](https://github.com/mswjs/interceptors#readme) - MIT
- [@mui/core-downloads-tracker@9.2.0](https://mui.com/) - MIT
- [@mui/material@9.2.0](https://mui.com/material-ui/) - MIT
- [@mui/private-theming@9.2.0](https://github.com/mui/material-ui/tree/master/packages/mui-private-theming) - MIT
- [@mui/styled-engine@9.1.1](https://mui.com/system/styled/) - MIT
- [@mui/system@9.2.0](https://mui.com/system/getting-started/) - MIT
- [@mui/types@9.1.1](https://github.com/mui/material-ui/tree/master/packages/mui-types) - MIT
- [@mui/types@9.4.0](https://github.com/mui/material-ui/tree/master/packages/mui-types) - MIT
- [@mui/utils@9.2.0](https://github.com/mui/material-ui/tree/master/packages/mui-utils) - MIT
- [@mui/utils@9.4.0](https://github.com/mui/material-ui/tree/master/packages/mui-utils) - MIT
- [@mui/x-data-grid@9.15.0](https://mui.com/x/react-data-grid/) - MIT
- [@mui/x-internals@9.15.0](https://mui.com/x/) - MIT
- [@mui/x-tree-view@9.15.0](https://mui.com/x/react-tree-view/) - MIT
- [@mui/x-virtualizer@0.7.3](https://mui.com) - MIT
- [@napi-rs/wasm-runtime@1.1.6](https://napi.rs/) - MIT
- [@neondatabase/serverless@1.1.0](https://neon.com) - MIT
- [@noble/ciphers@2.2.0](https://paulmillr.com/noble/) - MIT
- [@noble/hashes@2.2.0](https://paulmillr.com/noble/) - MIT
- [@open-draft/deferred-promise@2.2.0](https://github.com/open-draft/deferred-promise#readme) - MIT
- [@open-draft/deferred-promise@3.0.0](https://github.com/open-draft/deferred-promise#readme) - MIT
- [@open-draft/logger@0.3.0](https://github.com/open-draft/logger#readme) - MIT
- [@open-draft/until@2.1.0](https://github.com/open-draft/until#readme) - MIT
- [@opentelemetry/api-logs@0.221.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/api-logs) - Apache-2.0
- [@opentelemetry/api@1.9.1](https://github.com/open-telemetry/opentelemetry-js/tree/main/api) - Apache-2.0
- [@opentelemetry/context-async-hooks@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-context-async-hooks) - Apache-2.0
- [@opentelemetry/core@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-core) - Apache-2.0
- [@opentelemetry/exporter-trace-otlp-http@0.221.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/exporter-trace-otlp-http) - Apache-2.0
- [@opentelemetry/otlp-exporter-base@0.221.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/otlp-exporter-base) - Apache-2.0
- [@opentelemetry/otlp-transformer@0.221.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/otlp-transformer) - Apache-2.0
- [@opentelemetry/resources@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-resources) - Apache-2.0
- [@opentelemetry/sdk-logs@0.221.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/sdk-logs) - Apache-2.0
- [@opentelemetry/sdk-metrics@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/sdk-metrics) - Apache-2.0
- [@opentelemetry/sdk-trace-base@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-sdk-trace-base) - Apache-2.0
- [@opentelemetry/sdk-trace-node@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/opentelemetry-sdk-trace-node) - Apache-2.0
- [@opentelemetry/sdk-trace@2.10.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/sdk-trace) - Apache-2.0
- [@opentelemetry/semantic-conventions@1.43.0](https://github.com/open-telemetry/opentelemetry-js/tree/main/semantic-conventions) - Apache-2.0
- [@otplib/core@13.4.1](https://otplib.yeojz.dev) - MIT
- [@otplib/hotp@13.4.1](https://otplib.yeojz.dev) - MIT
- [@otplib/plugin-base32-scure@13.4.1](https://otplib.yeojz.dev) - MIT
- [@otplib/plugin-crypto-noble@13.4.1](https://otplib.yeojz.dev) - MIT
- [@otplib/totp@13.4.1](https://otplib.yeojz.dev) - MIT
- [@otplib/uri@13.4.1](https://otplib.yeojz.dev) - MIT
- [@oxc-parser/binding-android-arm-eabi@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-android-arm-eabi@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-android-arm64@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-android-arm64@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-darwin-arm64@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-darwin-arm64@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-darwin-x64@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-darwin-x64@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-freebsd-x64@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-freebsd-x64@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm-gnueabihf@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm-gnueabihf@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm-musleabihf@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm-musleabihf@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm64-gnu@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm64-gnu@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm64-musl@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-arm64-musl@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-ppc64-gnu@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-ppc64-gnu@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-riscv64-gnu@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-riscv64-gnu@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-riscv64-musl@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-riscv64-musl@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-s390x-gnu@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-s390x-gnu@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-x64-gnu@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-x64-gnu@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-x64-musl@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-linux-x64-musl@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-openharmony-arm64@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-openharmony-arm64@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-wasm32-wasi@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-wasm32-wasi@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-arm64-msvc@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-arm64-msvc@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-ia32-msvc@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-ia32-msvc@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-x64-msvc@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-parser/binding-win32-x64-msvc@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [@oxc-project/types@0.127.0](https://oxc.rs) - MIT
- [@oxc-project/types@0.140.0](https://oxc.rs) - MIT
- [@oxc-resolver/binding-android-arm-eabi@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-android-arm64@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-darwin-arm64@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-darwin-x64@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-freebsd-x64@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-arm-gnueabihf@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-arm-musleabihf@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-arm64-gnu@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-arm64-musl@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-ppc64-gnu@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-riscv64-gnu@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-riscv64-musl@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-s390x-gnu@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-x64-gnu@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-linux-x64-musl@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-openharmony-arm64@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-wasm32-wasi@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-win32-arm64-msvc@11.24.2](https://oxc.rs) - MIT
- [@oxc-resolver/binding-win32-x64-msvc@11.24.2](https://oxc.rs) - MIT
- [@pdf-lib/standard-fonts@1.0.0](https://github.com/Hopding/standard-fonts) - MIT
- [@pdf-lib/upng@1.0.1](https://github.com/Hopding/upng#readme) - MIT
- [@peculiar/asn1-android@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/android#readme) - MIT
- [@peculiar/asn1-cms@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/cms#readme) - MIT
- [@peculiar/asn1-csr@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/csr#readme) - MIT
- [@peculiar/asn1-ecc@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/ecc#readme) - MIT
- [@peculiar/asn1-pfx@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pfx#readme) - MIT
- [@peculiar/asn1-pkcs8@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pkcs8#readme) - MIT
- [@peculiar/asn1-pkcs9@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/pkcs9#readme) - MIT
- [@peculiar/asn1-rsa@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/rsa#readme) - MIT
- [@peculiar/asn1-schema@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/schema#readme) - MIT
- [@peculiar/asn1-x509-attr@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/x509-attr#readme) - MIT
- [@peculiar/asn1-x509@2.8.0](https://github.com/PeculiarVentures/asn1-schema/tree/master/packages/x509#readme) - MIT
- [@peculiar/utils@2.0.3](https://github.com/PeculiarVentures/pvtsutils#readme) - MIT
- [@peculiar/x509@1.14.3](https://github.com/PeculiarVentures/x509#readme) - MIT
- [@popperjs/core@2.11.8](https://github.com/popperjs/popper-core#readme) - MIT
- [@rolldown/pluginutils@1.0.0-beta.27](https://github.com/rolldown/rolldown#readme) - MIT
- [@rollup/pluginutils@5.4.0](https://github.com/rollup/plugins/tree/master/packages/pluginutils#readme) - MIT
- [@rollup/rollup-android-arm-eabi@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-android-arm64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-darwin-arm64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-darwin-x64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-freebsd-arm64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-freebsd-x64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-arm-gnueabihf@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-arm-musleabihf@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-arm64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-arm64-musl@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-loong64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-loong64-musl@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-ppc64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-ppc64-musl@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-riscv64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-riscv64-musl@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-s390x-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-x64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-linux-x64-musl@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-openbsd-x64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-openharmony-arm64@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-win32-arm64-msvc@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-win32-ia32-msvc@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-win32-x64-gnu@4.62.2](https://rollupjs.org/) - MIT
- [@rollup/rollup-win32-x64-msvc@4.62.2](https://rollupjs.org/) - MIT
- [@scure/base@2.2.0](https://paulmillr.com/noble/#scure) - MIT
- [@sentry/browser-utils@10.68.0](https://github.com/getsentry/sentry-javascript/tree/master/packages/browser-utils) - MIT
- [@sentry/browser@10.68.0](https://github.com/getsentry/sentry-javascript/tree/master/packages/browser) - MIT
- [@sentry/conventions@0.16.0](https://github.com/getsentry/sentry-conventions#readme) - MIT
- [@sentry/core@10.68.0](https://github.com/getsentry/sentry-javascript/tree/master/packages/core) - MIT
- [@sentry/feedback@10.68.0](https://github.com/getsentry/sentry-javascript/tree/master/packages/feedback) - MIT
- [@sentry/react@10.68.0](https://github.com/getsentry/sentry-javascript/tree/master/packages/react) - MIT
- [@sentry/replay-canvas@10.68.0](https://docs.sentry.io/platforms/javascript/session-replay/) - MIT
- [@sentry/replay@10.68.0](https://docs.sentry.io/platforms/javascript/session-replay/) - MIT
- [@simplewebauthn/browser@13.3.0](https://github.com/MasterKale/SimpleWebAuthn/tree/master/packages/browser#readme) - MIT
- [@simplewebauthn/server@13.3.2](https://github.com/MasterKale/SimpleWebAuthn/tree/master/packages/server#readme) - MIT
- [@smithy/core@3.30.0](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/core) - Apache-2.0
- [@smithy/core@3.42.0](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/core) - Apache-2.0
- [@smithy/credential-provider-imds@4.4.14](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/credential-provider-imds) - Apache-2.0
- [@smithy/fetch-http-handler@5.6.11](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/fetch-http-handler) - Apache-2.0
- [@smithy/node-http-handler@4.9.11](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/node-http-handler) - Apache-2.0
- [@smithy/signature-v4@5.6.10](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/signature-v4) - Apache-2.0
- [@smithy/signature-v4@5.7.6](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/signature-v4) - Apache-2.0
- [@smithy/types@4.16.1](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/types) - Apache-2.0
- [@smithy/types@4.21.0](https://github.com/smithy-lang/smithy-typescript/tree/main/packages/types) - Apache-2.0
- [@standard-schema/spec@1.1.0](https://standardschema.dev) - MIT
- [@storybook/builder-vite@10.5.4](https://github.com/storybookjs/storybook/tree/next/code/builders/builder-vite/#readme) - MIT
- [@storybook/csf-plugin@10.5.4](https://github.com/storybookjs/storybook/tree/next/code/lib/csf-plugin) - MIT
- [@storybook/global@5.0.0](https://github.com/storybookjs/global) - MIT
- [@storybook/icons@2.1.0](https://github.com/storybookjs/icons#readme) - MIT
- [@storybook/react-dom-shim@10.5.4](https://github.com/storybookjs/storybook/tree/next/code/lib/react-dom-shim) - MIT
- [@storybook/react-vite@10.5.4](https://github.com/storybookjs/storybook/tree/next/code/frameworks/react-vite) - MIT
- [@storybook/react@10.5.4](https://github.com/storybookjs/storybook/tree/next/code/renderers/react) - MIT
- [@tanstack/eslint-plugin-query@5.101.4](https://tanstack.com/query) - MIT
- [@tanstack/history@1.162.5](https://tanstack.com/router) - MIT
- [@tanstack/query-core@5.101.4](https://tanstack.com/query) - MIT
- [@tanstack/query-devtools@5.101.4](https://tanstack.com/query) - MIT
- [@tanstack/react-query-devtools@5.101.4](https://tanstack.com/query) - MIT
- [@tanstack/react-query@5.101.4](https://tanstack.com/query) - MIT
- [@tanstack/react-router@1.170.46](https://tanstack.com/router) - MIT
- [@tanstack/react-store@0.11.4](https://tanstack.com/store) - MIT
- [@tanstack/router-core@1.171.39](https://tanstack.com/router) - MIT
- [@tanstack/store@0.11.3](https://tanstack.com/store) - MIT
- [@testing-library/dom@10.4.1](https://github.com/testing-library/dom-testing-library#readme) - MIT
- [@testing-library/jest-dom@6.9.1](https://github.com/testing-library/jest-dom#readme) - MIT
- [@testing-library/react@16.3.2](https://github.com/testing-library/react-testing-library#readme) - MIT
- [@testing-library/user-event@14.6.1](https://github.com/testing-library/user-event#readme) - MIT
- [@tiptap/core@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-blockquote@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-bold@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-bubble-menu@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-bullet-list@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-code-block@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-code@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-document@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-dropcursor@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-floating-menu@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-gapcursor@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-hard-break@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-heading@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-horizontal-rule@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-image@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-italic@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-link@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-list-item@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-list-keymap@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-list@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-ordered-list@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-paragraph@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-placeholder@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-strike@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-text@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extension-underline@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/extensions@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/markdown@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/pm@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/react@3.31.3](https://tiptap.dev) - MIT
- [@tiptap/starter-kit@3.31.3](https://tiptap.dev) - MIT
- [@tybys/wasm-util@0.10.3](https://github.com/toyobayashi/wasm-util#readme) - MIT
- [@types/aria-query@5.0.4](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/aria-query) - MIT
- [@types/babel__core@7.20.5](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/babel__core) - MIT
- [@types/babel__generator@7.27.0](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/babel__generator) - MIT
- [@types/babel__template@7.4.4](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/babel__template) - MIT
- [@types/babel__traverse@7.28.0](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/babel__traverse) - MIT
- [@types/chai@5.2.3](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/chai) - MIT
- [@types/deep-eql@4.0.2](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/deep-eql) - MIT
- [@types/dns-packet@5.6.5](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/dns-packet) - MIT
- [@types/doctrine@0.0.9](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/doctrine) - MIT
- [@types/estree@1.0.9](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/estree) - MIT
- [@types/json-schema@7.0.15](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/json-schema) - MIT
- [@types/node@24.13.2](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node) - MIT
- [@types/parse-json@4.0.2](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/parse-json) - MIT
- [@types/pg@8.20.0](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/pg) - MIT
- [@types/prop-types@15.7.15](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/prop-types) - MIT
- [@types/qrcode@1.5.6](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/qrcode) - MIT
- [@types/react-dom@19.2.3](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom) - MIT
- [@types/react-transition-group@4.4.12](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-transition-group) - MIT
- [@types/react@19.2.17](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react) - MIT
- [@types/resolve@1.20.6](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/resolve) - MIT
- [@types/set-cookie-parser@2.4.10](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/set-cookie-parser) - MIT
- [@types/statuses@2.0.6](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/statuses) - MIT
- [@types/trusted-types@2.0.7](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/trusted-types) - MIT
- [@types/use-sync-external-store@0.0.6](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/use-sync-external-store) - MIT
- [@types/webidl-conversions@7.0.3](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/webidl-conversions) - MIT
- [@types/whatwg-url@13.0.0](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/whatwg-url) - MIT
- [@typescript-eslint/eslint-plugin@8.65.0](https://typescript-eslint.io/packages/eslint-plugin) - MIT
- [@typescript-eslint/parser@8.65.0](https://typescript-eslint.io/packages/parser) - MIT
- [@typescript-eslint/project-service@8.62.1](https://typescript-eslint.io) - MIT
- [@typescript-eslint/project-service@8.65.0](https://typescript-eslint.io) - MIT
- [@typescript-eslint/scope-manager@8.62.1](https://typescript-eslint.io/packages/scope-manager) - MIT
- [@typescript-eslint/scope-manager@8.65.0](https://typescript-eslint.io/packages/scope-manager) - MIT
- [@typescript-eslint/tsconfig-utils@8.62.1](https://typescript-eslint.io) - MIT
- [@typescript-eslint/tsconfig-utils@8.65.0](https://typescript-eslint.io) - MIT
- [@typescript-eslint/type-utils@8.65.0](https://typescript-eslint.io) - MIT
- [@typescript-eslint/types@8.62.1](https://typescript-eslint.io) - MIT
- [@typescript-eslint/types@8.65.0](https://typescript-eslint.io) - MIT
- [@typescript-eslint/typescript-estree@8.62.1](https://typescript-eslint.io/packages/typescript-estree) - MIT
- [@typescript-eslint/typescript-estree@8.65.0](https://typescript-eslint.io/packages/typescript-estree) - MIT
- [@typescript-eslint/utils@8.62.1](https://typescript-eslint.io/packages/utils) - MIT
- [@typescript-eslint/utils@8.65.0](https://typescript-eslint.io/packages/utils) - MIT
- [@typescript-eslint/visitor-keys@8.62.1](https://typescript-eslint.io) - MIT
- [@typescript-eslint/visitor-keys@8.65.0](https://typescript-eslint.io) - MIT
- [@unrs/resolver-binding-android-arm-eabi@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-android-arm64@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-darwin-arm64@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-darwin-x64@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-freebsd-x64@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-arm-gnueabihf@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-arm-musleabihf@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-arm64-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-arm64-musl@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-loong64-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-loong64-musl@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-ppc64-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-riscv64-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-riscv64-musl@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-s390x-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-x64-gnu@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-linux-x64-musl@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-openharmony-arm64@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-wasm32-wasi@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-win32-arm64-msvc@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-win32-ia32-msvc@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@unrs/resolver-binding-win32-x64-msvc@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [@vercel/cli-config@0.2.6](https://vercel.com/docs/projects/project-configuration/global-configuration) - Apache-2.0
- [@vercel/cli-exec@1.0.1](https://vercel.com) - Apache-2.0
- [@vercel/functions@3.9.7](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package) - Apache-2.0
- [@vercel/oidc@3.8.7](https://vercel.com) - Apache-2.0
- [@vitejs/plugin-react@4.7.0](https://github.com/vitejs/vite-plugin-react/tree/main/packages/plugin-react#readme) - MIT
- [@vitest/coverage-v8@4.1.12](https://vitest.dev/guide/coverage) - MIT
- [@vitest/expect@3.2.4](https://vitest.dev/api/expect) - MIT
- [@vitest/expect@4.1.12](https://vitest.dev/api/expect) - MIT
- [@vitest/mocker@4.1.12](https://github.com/vitest-dev/vitest/tree/main/packages/mocker) - MIT
- [@vitest/pretty-format@3.2.4](https://github.com/vitest-dev/vitest/tree/main/packages/pretty-format) - MIT
- [@vitest/pretty-format@4.1.12](https://github.com/vitest-dev/vitest/tree/main/packages/pretty-format) - MIT
- [@vitest/runner@4.1.12](https://vitest.dev/api/advanced/runner) - MIT
- [@vitest/snapshot@4.1.12](https://vitest.dev/guide/snapshot) - MIT
- [@vitest/spy@3.2.4](https://vitest.dev/api/mock) - MIT
- [@vitest/spy@4.1.12](https://vitest.dev/api/mock) - MIT
- [@vitest/utils@3.2.4](https://github.com/vitest-dev/vitest/tree/main/packages/utils) - MIT
- [@vitest/utils@4.1.12](https://github.com/vitest-dev/vitest/tree/main/packages/utils) - MIT
- [@webcontainer/env@1.1.1](https://github.com/stackblitz/webcontainer-core) - MIT
- [@xmldom/xmldom@0.9.12](https://github.com/xmldom/xmldom) - MIT
- [acorn-jsx-walk@2.0.0](https://github.com/sderosiaux/acorn-jsx-walk#readme) - MIT
- [acorn-jsx@5.3.2](https://github.com/acornjs/acorn-jsx) - MIT
- [acorn-loose@8.5.2](https://github.com/acornjs/acorn) - MIT
- [acorn-walk@8.3.5](https://github.com/acornjs/acorn) - MIT
- [acorn@8.17.0](https://github.com/acornjs/acorn) - MIT
- [ajv@6.15.0](https://ajv.js.org) - MIT
- [ajv@8.20.0](https://ajv.js.org) - MIT
- [ansi-regex@5.0.1](https://github.com/chalk/ansi-regex#readme) - MIT
- [ansi-styles@4.3.0](https://github.com/chalk/ansi-styles#readme) - MIT
- [ansi-styles@5.2.0](https://github.com/chalk/ansi-styles#readme) - MIT
- [argparse@2.0.1](https://github.com/nodeca/argparse#readme) - Python-2.0
- [aria-query@5.3.0](https://github.com/A11yance/aria-query#readme) - Apache-2.0
- [aria-query@5.3.2](https://github.com/A11yance/aria-query#readme) - Apache-2.0
- [array-buffer-byte-length@1.0.2](https://github.com/inspect-js/array-buffer-byte-length#readme) - MIT
- [array-includes@3.1.9](https://github.com/es-shims/array-includes#readme) - MIT
- [array.prototype.findlast@1.2.5](https://github.com/es-shims/Array.prototype.findLast#readme) - MIT
- [array.prototype.flat@1.3.3](https://github.com/es-shims/Array.prototype.flat#readme) - MIT
- [array.prototype.flatmap@1.3.3](https://github.com/es-shims/Array.prototype.flatMap#readme) - MIT
- [array.prototype.tosorted@1.1.4](https://github.com/es-shims/Array.prototype.toSorted#readme) - MIT
- [arraybuffer.prototype.slice@1.0.4](https://github.com/es-shims/ArrayBuffer.prototype.slice#readme) - MIT
- [asn1js@3.0.10](https://github.com/PeculiarVentures/ASN1.js#readme) - BSD-3-Clause
- [assertion-error@2.0.1](https://github.com/chaijs/assertion-error#readme) - MIT
- [ast-types@0.16.1](http://github.com/benjamn/ast-types) - MIT
- [ast-v8-to-istanbul@1.0.5](https://github.com/AriPerkkio/ast-v8-to-istanbul) - MIT
- [async-function@1.0.0](https://github.com/ljharb/async-function#readme) - MIT
- [available-typed-arrays@1.0.7](https://github.com/inspect-js/available-typed-arrays#readme) - MIT
- [babel-plugin-macros@3.1.0](https://github.com/kentcdodds/babel-plugin-macros#readme) - MIT
- [balanced-match@1.0.2](https://github.com/juliangruber/balanced-match#readme) - MIT
- [balanced-match@4.0.4](https://github.com/juliangruber/balanced-match#readme) - MIT
- [baseline-browser-mapping@2.10.41](https://github.com/web-platform-dx/baseline-browser-mapping#readme) - Apache-2.0
- [better-auth@1.7.28](https://better-auth.com) - MIT
- [better-call@1.4.6](https://github.com/better-auth/better-call#readme) - MIT
- [bidi-js@1.0.3](https://github.com/lojjic/bidi-js#readme) - MIT
- [bowser@2.14.1](https://github.com/bowser-js/bowser) - MIT
- [brace-expansion@1.1.16](https://github.com/juliangruber/brace-expansion#readme) - MIT
- [brace-expansion@5.0.8](https://github.com/juliangruber/brace-expansion#readme) - MIT
- [braces@3.0.3](https://github.com/micromatch/braces) - MIT
- [browserslist@4.28.4](https://github.com/browserslist/browserslist#readme) - MIT
- [bson@7.3.4](https://github.com/mongodb/js-bson#readme) - Apache-2.0
- [buffer-from@1.1.2](https://github.com/LinusU/buffer-from#readme) - MIT
- [bundle-name@4.1.0](https://github.com/sindresorhus/bundle-name#readme) - MIT
- [call-bind-apply-helpers@1.0.2](https://github.com/ljharb/call-bind-apply-helpers#readme) - MIT
- [call-bind@1.0.9](https://github.com/ljharb/call-bind#readme) - MIT
- [call-bound@1.0.4](https://github.com/ljharb/call-bound#readme) - MIT
- [callsites@3.1.0](https://github.com/sindresorhus/callsites#readme) - MIT
- [camelcase@5.3.1](https://github.com/sindresorhus/camelcase#readme) - MIT
- [caniuse-lite@1.0.30001800](https://github.com/browserslist/caniuse-lite#readme) - CC-BY-4.0
- [chai@5.3.3](http://chaijs.com) - MIT
- [chai@6.2.2](http://chaijs.com) - MIT
- [chalk@4.1.2](https://github.com/chalk/chalk#readme) - MIT
- [check-error@2.1.3](https://github.com/chaijs/check-error#readme) - MIT
- [chromatic@18.7.2](https://www.chromatic.com) - MIT
- [cli-width@4.1.0](https://github.com/knownasilya/cli-width) - ISC
- [cliui@6.0.0](https://github.com/yargs/cliui#readme) - ISC
- [cliui@8.0.1](https://github.com/yargs/cliui#readme) - ISC
- [clsx@2.1.1](https://github.com/lukeed/clsx#readme) - MIT
- [color-convert@2.0.1](https://github.com/Qix-/color-convert#readme) - MIT
- [color-name@1.1.4](https://github.com/colorjs/color-name) - MIT
- [commander@13.1.0](https://github.com/tj/commander.js#readme) - MIT
- [commander@14.0.3](https://github.com/tj/commander.js#readme) - MIT
- [concat-map@0.0.1](https://github.com/substack/node-concat-map#readme) - MIT
- [convert-source-map@1.9.0](https://github.com/thlorenz/convert-source-map) - MIT
- [convert-source-map@2.0.0](https://github.com/thlorenz/convert-source-map) - MIT
- [cookie-es@3.1.1](https://github.com/unjs/cookie-es#readme) - MIT
- [cookie@1.1.1](https://github.com/jshttp/cookie#readme) - MIT
- [cosmiconfig@7.1.0](https://github.com/davidtheclark/cosmiconfig#readme) - MIT
- [cross-spawn@7.1.2](https://github.com/moxystudio/node-cross-spawn) - MIT
- [css-tree@3.2.1](https://github.com/csstree/csstree#readme) - MIT
- [css.escape@1.5.1](https://mths.be/cssescape) - MIT
- [csstype@3.2.3](https://github.com/frenic/csstype#readme) - MIT
- [data-urls@7.0.0](https://github.com/jsdom/data-urls#readme) - MIT
- [data-view-buffer@1.0.2](https://github.com/inspect-js/data-view-buffer#readme) - MIT
- [data-view-byte-length@1.0.2](https://github.com/inspect-js/data-view-byte-length#readme) - MIT
- [data-view-byte-offset@1.0.1](https://github.com/inspect-js/data-view-byte-offset#readme) - MIT
- [debug@3.2.7](https://github.com/debug-js/debug#readme) - MIT
- [debug@4.4.3](https://github.com/debug-js/debug#readme) - MIT
- [decamelize@1.2.0](https://github.com/sindresorhus/decamelize#readme) - MIT
- [decimal.js@10.6.0](https://github.com/MikeMcl/decimal.js#readme) - MIT
- [deep-eql@5.0.2](https://github.com/chaijs/deep-eql#readme) - MIT
- [deep-is@0.1.4](https://github.com/thlorenz/deep-is#readme) - MIT
- [default-browser-id@5.0.1](https://github.com/sindresorhus/default-browser-id#readme) - MIT
- [default-browser@5.5.0](https://github.com/sindresorhus/default-browser#readme) - MIT
- [define-data-property@1.1.4](https://github.com/ljharb/define-data-property#readme) - MIT
- [define-lazy-prop@3.0.0](https://github.com/sindresorhus/define-lazy-prop#readme) - MIT
- [define-properties@1.2.1](https://github.com/ljharb/define-properties#readme) - MIT
- [defu@6.1.7](https://github.com/unjs/defu#readme) - MIT
- [dependency-cruiser@16.10.4](https://github.com/sverweij/dependency-cruiser) - MIT
- [dequal@2.0.3](https://github.com/lukeed/dequal#readme) - MIT
- [detect-libc@2.1.2](https://github.com/lovell/detect-libc#readme) - Apache-2.0
- [dijkstrajs@1.0.3](https://github.com/tcort/dijkstrajs) - MIT
- [dns-packet@5.6.1](https://github.com/mafintosh/dns-packet) - MIT
- [doctrine@2.1.0](https://github.com/eslint/doctrine) - Apache-2.0
- [doctrine@3.0.0](https://github.com/eslint/doctrine) - Apache-2.0
- [dom-accessibility-api@0.5.16](https://github.com/eps1lon/dom-accessibility-api#readme) - MIT
- [dom-accessibility-api@0.6.3](https://github.com/eps1lon/dom-accessibility-api#readme) - MIT
- [dom-helpers@5.2.1](https://github.com/react-bootstrap/dom-helpers#readme) - MIT
- [dompurify@3.5.0](https://github.com/cure53/DOMPurify) - (MPL-2.0 OR Apache-2.0)
- [drizzle-kit@0.31.10](https://orm.drizzle.team) - MIT
- [drizzle-orm@0.45.2](https://orm.drizzle.team) - Apache-2.0
- [dunder-proto@1.0.1](https://github.com/es-shims/dunder-proto#readme) - MIT
- [electron-to-chromium@1.5.385](https://github.com/Kilian/electron-to-chromium#readme) - ISC
- [emoji-regex@8.0.0](https://mths.be/emoji-regex) - MIT
- [empathic@2.0.1](https://github.com/lukeed/empathic#readme) - MIT
- [enhanced-resolve@5.24.1](http://github.com/webpack/enhanced-resolve) - MIT
- [entities@8.0.0](https://github.com/fb55/entities#readme) - BSD-2-Clause
- [error-ex@1.3.4](https://github.com/qix-/node-error-ex#readme) - MIT
- [es-abstract-get@1.0.0](https://github.com/ljharb/es-abstract-get#readme) - MIT
- [es-abstract@1.24.2](https://github.com/ljharb/es-abstract#readme) - MIT
- [es-define-property@1.0.1](https://github.com/ljharb/es-define-property#readme) - MIT
- [es-errors@1.3.0](https://github.com/ljharb/es-errors#readme) - MIT
- [es-iterator-helpers@1.4.0](https://github.com/es-shims/iterator-helpers#readme) - MIT
- [es-module-lexer@2.3.2](https://github.com/guybedford/es-module-lexer#readme) - MIT
- [es-object-atoms@1.1.2](https://github.com/ljharb/es-object-atoms#readme) - MIT
- [es-set-tostringtag@2.1.0](https://github.com/es-shims/es-set-tostringtag#readme) - MIT
- [es-shim-unscopables@1.1.0](https://github.com/ljharb/es-shim-unscopables#readme) - MIT
- [es-to-primitive@1.3.4](https://github.com/ljharb/es-to-primitive#readme) - MIT
- [esbuild@0.18.20](https://github.com/evanw/esbuild#readme) - MIT
- [esbuild@0.25.12](https://github.com/evanw/esbuild#readme) - MIT
- [esbuild@0.28.1](https://github.com/evanw/esbuild#readme) - MIT
- [escalade@3.2.0](https://github.com/lukeed/escalade#readme) - MIT
- [escape-string-regexp@4.0.0](https://github.com/sindresorhus/escape-string-regexp#readme) - MIT
- [eslint-import-context@0.1.9](https://github.com/un-ts/eslint-import-context#readme) - MIT
- [eslint-import-resolver-node@0.3.9](https://github.com/import-js/eslint-plugin-import) - MIT
- [eslint-import-resolver-typescript@4.4.5](https://github.com/import-js/eslint-import-resolver-typescript#readme) - ISC
- [eslint-module-utils@2.12.1](https://github.com/import-js/eslint-plugin-import#readme) - MIT
- [eslint-plugin-boundaries@5.4.0](https://github.com/javierbrea/eslint-plugin-boundaries#readme) - MIT
- [eslint-plugin-i18next@6.1.5](https://github.com/edvardchen/eslint-plugin-i18next#readme) - ISC
- [eslint-plugin-react-compiler@19.1.0-rc.2](https://github.com/facebook/react#readme) - MIT
- [eslint-plugin-react-hooks@7.1.1](https://react.dev/) - MIT
- [eslint-plugin-react@7.37.5](https://github.com/jsx-eslint/eslint-plugin-react) - MIT
- [eslint-scope@8.4.0](https://github.com/eslint/js/blob/main/packages/eslint-scope/README.md) - BSD-2-Clause
- [eslint-visitor-keys@3.4.3](https://github.com/eslint/js/blob/main/packages/eslint-visitor-keys/README.md) - Apache-2.0
- [eslint-visitor-keys@4.2.1](https://github.com/eslint/js/blob/main/packages/eslint-visitor-keys/README.md) - Apache-2.0
- [eslint-visitor-keys@5.0.1](https://github.com/eslint/js/blob/main/packages/eslint-visitor-keys/README.md) - Apache-2.0
- [eslint@9.39.4](https://eslint.org) - MIT
- [espree@10.4.0](https://github.com/eslint/js/blob/main/packages/espree/README.md) - BSD-2-Clause
- [esprima@4.0.1](http://esprima.org) - BSD-2-Clause
- [esquery@1.7.0](https://github.com/estools/esquery/) - BSD-3-Clause
- [esrecurse@4.3.0](https://github.com/estools/esrecurse) - BSD-2-Clause
- [estraverse@5.3.0](https://github.com/estools/estraverse) - BSD-2-Clause
- [estree-walker@2.0.2](https://github.com/Rich-Harris/estree-walker#readme) - MIT
- [estree-walker@3.0.3](https://github.com/Rich-Harris/estree-walker#readme) - MIT
- [esutils@2.0.3](https://github.com/estools/esutils) - BSD-2-Clause
- [execa@5.1.1](https://github.com/sindresorhus/execa#readme) - MIT
- [expect-type@1.4.0](https://github.com/mmkal/expect-type#readme) - Apache-2.0
- [fast-deep-equal@3.1.3](https://github.com/epoberezkin/fast-deep-equal#readme) - MIT
- [fast-equals@5.4.2](https://github.com/planttheidea/fast-equals#readme) - MIT
- [fast-json-stable-stringify@2.1.0](https://github.com/epoberezkin/fast-json-stable-stringify) - MIT
- [fast-levenshtein@2.0.6](https://github.com/hiddentao/fast-levenshtein#readme) - MIT
- [fast-string-truncated-width@3.0.3](https://github.com/fabiospampinato/fast-string-truncated-width#readme) - MIT
- [fast-string-width@3.0.2](https://github.com/fabiospampinato/fast-string-width#readme) - MIT
- [fast-uri@3.1.4](https://github.com/fastify/fast-uri) - BSD-3-Clause
- [fast-wrap-ansi@0.2.2](https://github.com/43081j/fast-wrap-ansi#readme) - MIT
- [fd-package-json@2.0.0](https://github.com/es-tooling/fd-package-json#readme) - MIT
- [fdir@6.5.0](https://github.com/thecodrr/fdir#readme) - MIT
- [fflate@0.8.3](https://101arrowz.github.io/fflate) - MIT
- [file-entry-cache@8.0.0](https://github.com/jaredwray/file-entry-cache#readme) - MIT
- [fill-range@7.1.1](https://github.com/jonschlinkert/fill-range) - MIT
- [find-root@1.1.0](https://github.com/js-n/find-root#readme) - MIT
- [find-up@4.1.0](https://github.com/sindresorhus/find-up#readme) - MIT
- [find-up@5.0.0](https://github.com/sindresorhus/find-up#readme) - MIT
- [flat-cache@4.0.1](https://github.com/jaredwray/flat-cache#readme) - MIT
- [flatted@3.4.2](https://github.com/WebReflection/flatted#readme) - ISC
- [for-each@0.3.5](https://github.com/Raynos/for-each) - MIT
- [formatly@0.3.0](https://github.com/JoshuaKGoldberg/formatly#readme) - MIT
- [fsevents@2.3.3](https://github.com/fsevents/fsevents) - MIT
- [function-bind@1.1.2](https://github.com/Raynos/function-bind) - MIT
- [function.prototype.name@1.2.0](https://github.com/es-shims/Function.prototype.name#readme) - MIT
- [functions-have-names@1.2.3](https://github.com/inspect-js/functions-have-names#readme) - MIT
- [generator-function@2.0.1](https://github.com/TimothyGu/generator-function#readme) - MIT
- [gensync@1.0.0-beta.2](https://github.com/loganfsmyth/gensync) - MIT
- [get-caller-file@2.0.5](https://github.com/stefanpenner/get-caller-file#readme) - ISC
- [get-intrinsic@1.3.0](https://github.com/ljharb/get-intrinsic#readme) - MIT
- [get-proto@1.0.1](https://github.com/ljharb/get-proto#readme) - MIT
- [get-stream@6.0.1](https://github.com/sindresorhus/get-stream#readme) - MIT
- [get-symbol-description@1.1.0](https://github.com/inspect-js/get-symbol-description#readme) - MIT
- [get-tsconfig@4.14.0](https://github.com/privatenumber/get-tsconfig#readme) - MIT
- [glob-parent@6.0.2](https://github.com/gulpjs/glob-parent#readme) - ISC
- [glob@13.0.6](https://github.com/isaacs/node-glob#readme) - BlueOak-1.0.0
- [global-directory@4.0.1](https://github.com/sindresorhus/global-directory#readme) - MIT
- [globals@14.0.0](https://github.com/sindresorhus/globals#readme) - MIT
- [globalthis@1.0.4](https://github.com/ljharb/System.global#readme) - MIT
- [gopd@1.2.0](https://github.com/ljharb/gopd#readme) - MIT
- [graceful-fs@4.2.11](https://github.com/isaacs/node-graceful-fs#readme) - ISC
- [graphql@16.14.2](https://github.com/graphql/graphql-js) - MIT
- [handlebars@4.7.9](https://handlebarsjs.com/) - MIT
- [has-bigints@1.1.0](https://github.com/ljharb/has-bigints#readme) - MIT
- [has-flag@4.0.0](https://github.com/sindresorhus/has-flag#readme) - MIT
- [has-property-descriptors@1.0.2](https://github.com/inspect-js/has-property-descriptors#readme) - MIT
- [has-proto@1.2.0](https://github.com/inspect-js/has-proto#readme) - MIT
- [has-symbols@1.1.0](https://github.com/ljharb/has-symbols#readme) - MIT
- [has-tostringtag@1.0.2](https://github.com/inspect-js/has-tostringtag#readme) - MIT
- [hasown@2.0.4](https://github.com/inspect-js/hasOwn#readme) - MIT
- [headers-polyfill@5.0.1](https://github.com/mswjs/headers-polyfill#readme) - MIT
- [hermes-estree@0.25.1](https://github.com/facebook/hermes#readme) - MIT
- [hermes-parser@0.25.1](https://github.com/facebook/hermes#readme) - MIT
- [hoist-non-react-statics@3.3.2](https://github.com/mridgway/hoist-non-react-statics#readme) - BSD-3-Clause
- [hono@4.13.16](https://hono.dev) - MIT
- [html-encoding-sniffer@6.0.0](https://github.com/jsdom/html-encoding-sniffer#readme) - MIT
- [html-escaper@2.0.2](https://github.com/WebReflection/html-escaper) - MIT
- [human-signals@2.1.0](https://git.io/JeluP) - Apache-2.0
- [ignore@5.3.2](https://github.com/kaelzhang/node-ignore#readme) - MIT
- [ignore@7.0.5](https://github.com/kaelzhang/node-ignore#readme) - MIT
- [ignore@7.0.6](https://github.com/kaelzhang/node-ignore#readme) - MIT
- [import-fresh@3.3.1](https://github.com/sindresorhus/import-fresh#readme) - MIT
- [imurmurhash@0.1.4](https://github.com/jensyt/imurmurhash-js) - MIT
- [indent-string@4.0.0](https://github.com/sindresorhus/indent-string#readme) - MIT
- [ini@4.1.1](https://github.com/npm/ini#readme) - ISC
- [internal-slot@1.1.0](https://github.com/ljharb/internal-slot#readme) - MIT
- [interpret@3.1.1](https://github.com/gulpjs/interpret#readme) - MIT
- [is-array-buffer@3.0.5](https://github.com/inspect-js/is-array-buffer#readme) - MIT
- [is-arrayish@0.2.1](https://github.com/qix-/node-is-arrayish#readme) - MIT
- [is-async-function@2.1.1](https://github.com/inspect-js/is-async-function#readme) - MIT
- [is-bigint@1.1.0](https://github.com/inspect-js/is-bigint#readme) - MIT
- [is-boolean-object@1.2.2](https://github.com/inspect-js/is-boolean-object#readme) - MIT
- [is-bun-module@2.0.0](https://github.com/SunsetTechuila/is-bun-module) - MIT
- [is-callable@1.2.7](https://github.com/inspect-js/is-callable#readme) - MIT
- [is-core-module@2.16.1](https://github.com/inspect-js/is-core-module) - MIT
- [is-core-module@2.16.2](https://github.com/inspect-js/is-core-module) - MIT
- [is-data-view@1.0.2](https://github.com/inspect-js/is-data-view#readme) - MIT
- [is-date-object@1.1.0](https://github.com/inspect-js/is-date-object#readme) - MIT
- [is-docker@3.0.0](https://github.com/sindresorhus/is-docker#readme) - MIT
- [is-document.all@1.0.0](https://github.com/inspect-js/is-document.all#readme) - MIT
- [is-extglob@2.1.1](https://github.com/jonschlinkert/is-extglob) - MIT
- [is-finalizationregistry@1.1.1](https://github.com/inspect-js/is-finalizationregistry#readme) - MIT
- [is-fullwidth-code-point@3.0.0](https://github.com/sindresorhus/is-fullwidth-code-point#readme) - MIT
- [is-generator-function@1.1.2](https://github.com/inspect-js/is-generator-function#readme) - MIT
- [is-glob@4.0.3](https://github.com/micromatch/is-glob) - MIT
- [is-inside-container@1.0.0](https://github.com/sindresorhus/is-inside-container#readme) - MIT
- [is-installed-globally@1.0.0](https://github.com/sindresorhus/is-installed-globally#readme) - MIT
- [is-map@2.0.3](https://github.com/inspect-js/is-map#readme) - MIT
- [is-negative-zero@2.0.3](https://github.com/inspect-js/is-negative-zero) - MIT
- [is-node-process@1.2.0](https://github.com/mswjs/is-node-process#readme) - MIT
- [is-number-object@1.1.1](https://github.com/inspect-js/is-number-object#readme) - MIT
- [is-number@7.0.0](https://github.com/jonschlinkert/is-number) - MIT
- [is-path-inside@4.0.0](https://github.com/sindresorhus/is-path-inside#readme) - MIT
- [is-potential-custom-element-name@1.0.1](https://github.com/mathiasbynens/is-potential-custom-element-name) - MIT
- [is-regex@1.2.1](https://github.com/inspect-js/is-regex) - MIT
- [is-set@2.0.3](https://github.com/inspect-js/is-set#readme) - MIT
- [is-shared-array-buffer@1.0.4](https://github.com/inspect-js/is-shared-array-buffer#readme) - MIT
- [is-stream@2.0.1](https://github.com/sindresorhus/is-stream#readme) - MIT
- [is-string@1.1.1](https://github.com/inspect-js/is-string#readme) - MIT
- [is-symbol@1.1.1](https://github.com/inspect-js/is-symbol#readme) - MIT
- [is-typed-array@1.1.15](https://github.com/inspect-js/is-typed-array#readme) - MIT
- [is-weakmap@2.0.2](https://github.com/inspect-js/is-weakmap#readme) - MIT
- [is-weakref@1.1.1](https://github.com/inspect-js/is-weakref#readme) - MIT
- [is-weakset@2.0.4](https://github.com/inspect-js/is-weakset#readme) - MIT
- [is-wsl@3.1.1](https://github.com/sindresorhus/is-wsl#readme) - MIT
- [isarray@2.0.5](https://github.com/juliangruber/isarray) - MIT
- [isbot@5.1.44](https://isbot.js.org) - Unlicense
- [isexe@2.0.0](https://github.com/isaacs/isexe#readme) - ISC
- [istanbul-lib-coverage@3.2.2](https://istanbul.js.org/) - BSD-3-Clause
- [istanbul-lib-report@3.0.1](https://istanbul.js.org/) - BSD-3-Clause
- [istanbul-reports@3.2.0](https://istanbul.js.org/) - BSD-3-Clause
- [iterator.prototype@1.1.5](https://github.com/ljharb/Iterator.prototype#readme) - MIT
- [jiti@2.7.0](https://github.com/unjs/jiti#readme) - MIT
- [jose@5.10.0](https://github.com/panva/jose) - MIT
- [jose@6.2.3](https://github.com/panva/jose) - MIT
- [js-tokens@10.0.0](https://github.com/lydell/js-tokens#readme) - MIT
- [js-tokens@4.0.0](https://github.com/lydell/js-tokens#readme) - MIT
- [js-yaml@4.3.0](https://github.com/nodeca/js-yaml#readme) - MIT
- [jsdom@29.1.1](https://github.com/jsdom/jsdom#readme) - MIT
- [jsesc@3.1.0](https://mths.be/jsesc) - MIT
- [json-buffer@3.0.1](https://github.com/dominictarr/json-buffer) - MIT
- [json-parse-even-better-errors@2.3.1](https://github.com/npm/json-parse-even-better-errors#readme) - MIT
- [json-schema-traverse@0.4.1](https://github.com/epoberezkin/json-schema-traverse#readme) - MIT
- [json-schema-traverse@1.0.0](https://github.com/epoberezkin/json-schema-traverse#readme) - MIT
- [json-stable-stringify-without-jsonify@1.0.1](https://github.com/samn/json-stable-stringify) - MIT
- [json5@2.2.3](http://json5.org/) - MIT
- [jsonc-parser@3.3.1](https://github.com/microsoft/node-jsonc-parser#readme) - MIT
- [jsx-ast-utils@3.3.5](https://github.com/jsx-eslint/jsx-ast-utils#readme) - MIT
- [keyv@4.5.4](https://github.com/jaredwray/keyv) - MIT
- [kleur@3.0.3](https://github.com/lukeed/kleur#readme) - MIT
- [knip@6.29.0](https://knip.dev) - ISC
- [kysely@0.29.2](https://kysely.dev) - MIT
- [levn@0.4.1](https://github.com/gkz/levn) - MIT
- [libxml2-wasm@0.7.2](https://jameslan.github.io/libxml2-wasm/) - MIT
- [lines-and-columns@1.2.4](https://github.com/eventualbuddha/lines-and-columns#readme) - MIT
- [linkifyjs@4.3.3](https://linkify.js.org) - MIT
- [locate-path@5.0.0](https://github.com/sindresorhus/locate-path#readme) - MIT
- [locate-path@6.0.0](https://github.com/sindresorhus/locate-path#readme) - MIT
- [lodash.merge@4.6.2](https://lodash.com/) - MIT
- [loose-envify@1.4.0](https://github.com/zertosh/loose-envify) - MIT
- [loupe@3.2.1](https://github.com/chaijs/loupe) - MIT
- [lru-cache@11.5.2](https://github.com/isaacs/node-lru-cache#readme) - BlueOak-1.0.0
- [lru-cache@5.1.1](https://github.com/isaacs/node-lru-cache#readme) - ISC
- [lz-string@1.5.0](http://pieroxy.net/blog/pages/lz-string/index.html) - MIT
- [magic-string@0.30.21](https://github.com/Rich-Harris/magic-string#readme) - MIT
- [magicast@0.5.4](https://github.com/unjs/magicast#readme) - MIT
- [make-dir@4.0.0](https://github.com/sindresorhus/make-dir#readme) - MIT
- [marked@17.0.6](https://marked.js.org) - MIT
- [marked@18.0.7](https://marked.js.org) - MIT
- [math-intrinsics@1.1.0](https://github.com/es-shims/math-intrinsics#readme) - MIT
- [mdn-data@2.27.1](https://developer.mozilla.org) - CC0-1.0
- [memoize@10.2.0](https://github.com/sindresorhus/memoize#readme) - MIT
- [memory-pager@1.5.0](https://github.com/mafintosh/memory-pager) - MIT
- [merge-stream@2.0.0](https://github.com/grncdr/merge-stream#readme) - MIT
- [micromatch@4.0.8](https://github.com/micromatch/micromatch) - MIT
- [mimic-fn@2.1.0](https://github.com/sindresorhus/mimic-fn#readme) - MIT
- [mimic-function@5.0.1](https://github.com/sindresorhus/mimic-function#readme) - MIT
- [min-indent@1.0.1](https://github.com/thejameskyle/min-indent#readme) - MIT
- [minimatch@10.2.5](https://github.com/isaacs/minimatch#readme) - BlueOak-1.0.0
- [minimatch@3.1.5](https://github.com/isaacs/minimatch#readme) - ISC
- [minimist@1.2.8](https://github.com/minimistjs/minimist) - MIT
- [minipass@7.1.3](https://github.com/isaacs/minipass#readme) - BlueOak-1.0.0
- [mongodb-connection-string-url@7.0.2](https://github.com/mongodb-js/mongodb-connection-string-url) - Apache-2.0
- [mongodb@7.10.0](https://github.com/mongodb/node-mongodb-native) - Apache-2.0
- [ms@2.1.3](https://github.com/vercel/ms#readme) - MIT
- [msw@2.15.0](https://mswjs.io) - MIT
- [mute-stream@3.0.0](https://github.com/npm/mute-stream#readme) - ISC
- [nanoid@3.3.18](https://github.com/ai/nanoid#readme) - MIT
- [nanostores@1.4.0](https://github.com/nanostores/nanostores#readme) - MIT
- [napi-postinstall@0.3.4](https://github.com/un-ts/napi-postinstall#readme) - MIT
- [natural-compare@1.4.0](https://github.com/litejs/natural-compare-lite#readme) - MIT
- [neo-async@2.6.2](https://github.com/suguru03/neo-async) - MIT
- [node-exports-info@1.6.2](https://github.com/inspect-js/node-exports-info#readme) - MIT
- [node-releases@2.0.50](https://github.com/chicoxyzzy/node-releases#readme) - MIT
- [nodemailer@10.3.1](https://nodemailer.com/) - MIT-0
- [npm-run-path@4.0.1](https://github.com/sindresorhus/npm-run-path#readme) - MIT
- [object-assign@4.1.1](https://github.com/sindresorhus/object-assign#readme) - MIT
- [object-inspect@1.13.4](https://github.com/inspect-js/object-inspect) - MIT
- [object-keys@1.1.1](https://github.com/ljharb/object-keys#readme) - MIT
- [object.assign@4.1.7](https://github.com/ljharb/object.assign#readme) - MIT
- [object.entries@1.1.9](https://github.com/es-shims/Object.entries#readme) - MIT
- [object.fromentries@2.0.8](https://github.com/es-shims/Object.fromEntries#readme) - MIT
- [object.values@1.2.1](https://github.com/es-shims/Object.values#readme) - MIT
- [obug@2.1.4](https://github.com/sxzz/obug#readme) - MIT
- [onetime@5.1.2](https://github.com/sindresorhus/onetime#readme) - MIT
- [open@10.2.0](https://github.com/sindresorhus/open#readme) - MIT
- [optionator@0.9.4](https://github.com/gkz/optionator) - MIT
- [orderedmap@2.1.1](https://github.com/marijnh/orderedmap#readme) - MIT
- [os-paths@4.4.0](https://github.com/rivy/js.os-paths#readme) - MIT
- [otplib@13.4.1](https://otplib.yeojz.dev) - MIT
- [outvariant@1.4.3](https://github.com/open-draft/outvariant#readme) - MIT
- [own-keys@1.0.1](https://github.com/ljharb/own-keys#readme) - MIT
- [oxc-parser@0.127.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [oxc-parser@0.140.0](https://oxc.rs/docs/guide/usage/parser) - MIT
- [oxc-resolver@11.24.2](https://oxc.rs) - MIT
- [p-limit@2.3.0](https://github.com/sindresorhus/p-limit#readme) - MIT
- [p-limit@3.1.0](https://github.com/sindresorhus/p-limit#readme) - MIT
- [p-locate@4.1.0](https://github.com/sindresorhus/p-locate#readme) - MIT
- [p-locate@5.0.0](https://github.com/sindresorhus/p-locate#readme) - MIT
- [p-try@2.2.0](https://github.com/sindresorhus/p-try#readme) - MIT
- [pako@1.0.11](https://github.com/nodeca/pako) - (MIT AND Zlib)
- [parent-module@1.0.1](https://github.com/sindresorhus/parent-module#readme) - MIT
- [parse-json@5.2.0](https://github.com/sindresorhus/parse-json#readme) - MIT
- [parse5@8.0.1](https://parse5.js.org) - MIT
- [path-exists@4.0.0](https://github.com/sindresorhus/path-exists#readme) - MIT
- [path-key@3.1.1](https://github.com/sindresorhus/path-key#readme) - MIT
- [path-parse@1.0.7](https://github.com/jbgutierrez/path-parse#readme) - MIT
- [path-scurry@2.0.2](https://github.com/isaacs/path-scurry#readme) - BlueOak-1.0.0
- [path-to-regexp@6.3.0](https://github.com/pillarjs/path-to-regexp#readme) - MIT
- [path-type@4.0.0](https://github.com/sindresorhus/path-type#readme) - MIT
- [pathe@2.0.3](https://github.com/unjs/pathe#readme) - MIT
- [pathval@2.0.1](https://github.com/chaijs/pathval) - MIT
- [pdf-lib@1.17.1](https://pdf-lib.js.org) - MIT
- [pg-cloudflare@1.4.0](https://github.com/brianc/node-postgres#readme) - MIT
- [pg-connection-string@2.14.0](https://github.com/brianc/node-postgres/tree/master/packages/pg-connection-string) - MIT
- [pg-int8@1.0.1](https://github.com/charmander/pg-int8#readme) - ISC
- [pg-pool@3.14.0](https://github.com/brianc/node-postgres/tree/master/packages/pg-pool#readme) - MIT
- [pg-protocol@1.15.0](https://github.com/brianc/node-postgres#readme) - MIT
- [pg-types@2.2.0](https://github.com/brianc/node-pg-types) - MIT
- [pg@8.22.0](https://github.com/brianc/node-postgres) - MIT
- [pgpass@1.0.5](https://github.com/hoegaarden/pgpass#readme) - MIT
- [picocolors@1.1.1](https://github.com/alexeyraspopov/picocolors#readme) - ISC
- [picomatch@2.3.2](https://github.com/micromatch/picomatch) - MIT
- [picomatch@4.0.5](https://github.com/micromatch/picomatch) - MIT
- [pixelmatch@7.2.0](https://github.com/mapbox/pixelmatch#readme) - ISC
- [playwright-core@1.62.0](https://playwright.dev) - Apache-2.0
- [pngjs@5.0.0](https://github.com/lukeapage/pngjs) - MIT
- [pngjs@7.0.0](https://github.com/lukeapage/pngjs) - MIT
- [possible-typed-array-names@1.1.0](https://github.com/ljharb/possible-typed-array-names#readme) - MIT
- [postcss@8.5.23](https://postcss.org/) - MIT
- [postgres-array@2.0.0](https://github.com/bendrucker/postgres-array#readme) - MIT
- [postgres-bytea@1.0.1](https://github.com/bendrucker/postgres-bytea#readme) - MIT
- [postgres-date@1.0.7](https://github.com/bendrucker/postgres-date#readme) - MIT
- [postgres-interval@1.2.0](https://github.com/bendrucker/postgres-interval#readme) - MIT
- [prelude-ls@1.2.1](http://preludels.com) - MIT
- [pretty-format@27.5.1](https://github.com/facebook/jest#readme) - MIT
- [prompts@2.4.2](https://github.com/terkelg/prompts#readme) - MIT
- [prop-types@15.8.1](https://facebook.github.io/react/) - MIT
- [prosemirror-changeset@2.4.2](https://www.npmjs.com/package/prosemirror-changeset/v/2.4.2) - MIT
- [prosemirror-commands@1.7.2](https://www.npmjs.com/package/prosemirror-commands/v/1.7.2) - MIT
- [prosemirror-dropcursor@1.8.3](https://www.npmjs.com/package/prosemirror-dropcursor/v/1.8.3) - MIT
- [prosemirror-gapcursor@1.4.1](https://github.com/prosemirror/prosemirror-gapcursor#readme) - MIT
- [prosemirror-history@1.5.0](https://github.com/prosemirror/prosemirror-history#readme) - MIT
- [prosemirror-inputrules@1.5.1](https://github.com/prosemirror/prosemirror-inputrules#readme) - MIT
- [prosemirror-keymap@1.2.3](https://github.com/prosemirror/prosemirror-keymap#readme) - MIT
- [prosemirror-model@1.25.11](https://www.npmjs.com/package/prosemirror-model/v/1.25.11) - MIT
- [prosemirror-schema-list@1.5.1](https://github.com/prosemirror/prosemirror-schema-list#readme) - MIT
- [prosemirror-state@1.4.4](https://github.com/prosemirror/prosemirror-state#readme) - MIT
- [prosemirror-tables@1.8.5](https://github.com/ProseMirror/prosemirror-tables#readme) - MIT
- [prosemirror-transform@1.12.1](https://www.npmjs.com/package/prosemirror-transform/v/1.12.1) - MIT
- [prosemirror-view@1.42.3](https://www.npmjs.com/package/prosemirror-view/v/1.42.3) - MIT
- [punycode@2.3.1](https://mths.be/punycode) - MIT
- [pvtsutils@1.3.6](https://github.com/PeculiarVentures/pvtsutils#readme) - MIT
- [pvutils@1.1.5](https://github.com/PeculiarVentures/pvutils#readme) - MIT
- [qrcode@1.5.4](http://github.com/soldair/node-qrcode) - MIT
- [qs@6.16.2](https://github.com/ljharb/qs) - BSD-3-Clause
- [react-docgen-typescript@2.4.0](https://github.com/styleguidist/react-docgen-typescript/) - MIT
- [react-docgen@8.0.3](https://github.com/reactjs/react-docgen#readme) - MIT
- [react-dom@19.2.8](https://react.dev/) - MIT
- [react-is@16.13.1](https://react.dev/) - MIT
- [react-is@17.0.2](https://react.dev/) - MIT
- [react-is@19.2.7](https://react.dev/) - MIT
- [react-is@19.3.0](https://react.dev/) - MIT
- [react-refresh@0.17.0](https://react.dev/) - MIT
- [react-transition-group@4.4.5](https://github.com/reactjs/react-transition-group#readme) - BSD-3-Clause
- [react@19.2.8](https://react.dev/) - MIT
- [recast@0.23.12](http://github.com/benjamn/recast) - MIT
- [rechoir@0.8.0](https://github.com/gulpjs/rechoir#readme) - MIT
- [redent@3.0.0](https://github.com/sindresorhus/redent#readme) - MIT
- [reflect-metadata@0.2.2](http://rbuckton.github.io/reflect-metadata) - Apache-2.0
- [reflect.getprototypeof@1.0.10](https://github.com/es-shims/Reflect.getPrototypeOf) - MIT
- [regexp-tree@0.1.27](https://github.com/DmitrySoshnikov/regexp-tree) - MIT
- [regexp.prototype.flags@1.5.4](https://github.com/es-shims/RegExp.prototype.flags#readme) - MIT
- [require-directory@2.1.1](https://github.com/troygoode/node-require-directory/) - MIT
- [require-from-string@2.0.2](https://github.com/floatdrop/require-from-string#readme) - MIT
- [require-main-filename@2.0.0](https://github.com/yargs/require-main-filename#readme) - ISC
- [requireindex@1.1.0](https://github.com/stephenhandley/requireindex#readme) - MIT
- [reselect@5.3.0](https://github.com/reduxjs/reselect#readme) - MIT
- [resolve-from@4.0.0](https://github.com/sindresorhus/resolve-from#readme) - MIT
- [resolve-pkg-maps@1.0.0](https://github.com/privatenumber/resolve-pkg-maps#readme) - MIT
- [resolve@1.22.12](https://github.com/browserify/resolve#readme) - MIT
- [resolve@2.0.0-next.7](https://github.com/browserify/resolve#readme) - MIT
- [rettime@0.11.11](https://github.com/kettanaito/rettime#readme) - MIT
- [rollup@4.62.2](https://rollupjs.org/) - MIT
- [rope-sequence@1.3.4](https://github.com/marijnh/rope-sequence#readme) - MIT
- [rou3@0.9.2](https://github.com/h3js/rou3#readme) - MIT
- [run-applescript@7.1.0](https://github.com/sindresorhus/run-applescript#readme) - MIT
- [safe-array-concat@1.1.4](https://github.com/ljharb/safe-array-concat#readme) - MIT
- [safe-push-apply@1.0.0](https://github.com/ljharb/safe-push-apply#readme) - MIT
- [safe-regex-test@1.1.0](https://github.com/ljharb/safe-regex-test#readme) - MIT
- [safe-regex@2.1.1](https://github.com/davisjam/safe-regex) - MIT
- [saxes@6.0.0](https://github.com/lddubeau/saxes#readme) - ISC
- [scheduler@0.27.0](https://react.dev/) - MIT
- [semver@6.3.1](https://github.com/npm/node-semver#readme) - ISC
- [semver@7.8.5](https://github.com/npm/node-semver#readme) - ISC
- [seroval-plugins@1.6.12](https://github.com/lxsmnsyc/seroval/tree/main/packages/plugins) - MIT
- [seroval@1.6.12](https://github.com/lxsmnsyc/seroval/tree/main/packages/seroval) - MIT
- [set-blocking@2.0.0](https://github.com/yargs/set-blocking#readme) - ISC
- [set-cookie-parser@3.1.1](https://github.com/nfriedly/set-cookie-parser) - MIT
- [set-cookie-parser@3.2.2](https://github.com/nfriedly/set-cookie-parser) - MIT
- [set-function-length@1.2.2](https://github.com/ljharb/set-function-length#readme) - MIT
- [set-function-name@2.0.2](https://github.com/ljharb/set-function-name#readme) - MIT
- [set-proto@1.0.0](https://github.com/ljharb/set-proto#readme) - MIT
- [sharp@0.35.5](https://sharp.pixelplumbing.com) - Apache-2.0
- [shebang-command@2.0.0](https://github.com/kevva/shebang-command#readme) - MIT
- [shebang-regex@3.0.0](https://github.com/sindresorhus/shebang-regex#readme) - MIT
- [side-channel-list@1.0.1](https://github.com/ljharb/side-channel-list#readme) - MIT
- [side-channel-map@1.0.1](https://github.com/ljharb/side-channel-map#readme) - MIT
- [side-channel-weakmap@1.0.2](https://github.com/ljharb/side-channel-weakmap#readme) - MIT
- [side-channel@1.1.1](https://github.com/ljharb/side-channel#readme) - MIT
- [siginfo@2.0.0](https://github.com/emilbayes/siginfo#readme) - ISC
- [signal-exit@3.0.7](https://github.com/tapjs/signal-exit#readme) - ISC
- [signal-exit@4.1.0](https://github.com/tapjs/signal-exit#readme) - ISC
- [sisteransi@1.0.5](https://github.com/terkelg/sisteransi#readme) - MIT
- [smol-toml@1.7.1](https://github.com/squirrelchat/smol-toml#readme) - BSD-3-Clause
- [source-map-js@1.2.2](https://github.com/7rulnik/source-map-js) - BSD-3-Clause
- [source-map-support@0.5.21](https://github.com/evanw/node-source-map-support#readme) - MIT
- [source-map@0.5.7](https://github.com/mozilla/source-map) - BSD-3-Clause
- [source-map@0.6.1](https://github.com/mozilla/source-map) - BSD-3-Clause
- [sparse-bitfield@3.0.3](https://github.com/mafintosh/sparse-bitfield) - MIT
- [split2@4.2.0](https://github.com/mcollina/split2#readme) - ISC
- [stable-hash-x@0.2.0](https://github.com/un-ts/stable-hash-x#readme) - MIT
- [stackback@0.0.2](https://github.com/shtylman/node-stackback#readme) - MIT
- [statuses@2.0.2](https://github.com/jshttp/statuses#readme) - MIT
- [std-env@4.2.0](https://github.com/unjs/std-env#readme) - MIT
- [stop-iteration-iterator@1.1.0](https://github.com/ljharb/stop-iteration-iterator#readme) - MIT
- [storybook@10.5.4](https://storybook.js.org) - MIT
- [strict-event-emitter@0.5.1](https://github.com/open-draft/strict-event-emitter#readme) - MIT
- [string-width@4.2.3](https://github.com/sindresorhus/string-width#readme) - MIT
- [string.prototype.matchall@4.0.12](https://github.com/es-shims/String.prototype.matchAll#readme) - MIT
- [string.prototype.repeat@1.0.0](https://mths.be/repeat) - MIT
- [string.prototype.trim@1.2.11](https://github.com/es-shims/String.prototype.trim#readme) - MIT
- [string.prototype.trimend@1.0.10](https://github.com/es-shims/String.prototype.trimEnd#readme) - MIT
- [string.prototype.trimstart@1.0.8](https://github.com/es-shims/String.prototype.trimStart#readme) - MIT
- [strip-ansi@6.0.1](https://github.com/chalk/strip-ansi#readme) - MIT
- [strip-bom@3.0.0](https://github.com/sindresorhus/strip-bom#readme) - MIT
- [strip-final-newline@2.0.0](https://github.com/sindresorhus/strip-final-newline#readme) - MIT
- [strip-indent@3.0.0](https://github.com/sindresorhus/strip-indent#readme) - MIT
- [strip-indent@4.1.1](https://github.com/sindresorhus/strip-indent#readme) - MIT
- [strip-json-comments@3.1.1](https://github.com/sindresorhus/strip-json-comments#readme) - MIT
- [strip-json-comments@5.0.3](https://github.com/sindresorhus/strip-json-comments#readme) - MIT
- [stripe@19.0.0](https://github.com/stripe/stripe-node) - MIT
- [stylis@4.2.0](https://github.com/thysultan/stylis.js) - MIT
- [supports-color@7.2.0](https://github.com/chalk/supports-color#readme) - MIT
- [supports-preserve-symlinks-flag@1.0.0](https://github.com/inspect-js/node-supports-preserve-symlinks-flag#readme) - MIT
- [symbol-tree@3.2.4](https://github.com/jsdom/js-symbol-tree#symbol-tree) - MIT
- [tagged-tag@1.0.0](https://github.com/sindresorhus/tagged-tag#readme) - MIT
- [tapable@2.3.3](https://github.com/webpack/tapable) - MIT
- [teamcity-service-messages@0.1.14](https://github.com/pifantastic/teamcity-service-messages#readme) - MIT
- [tiny-invariant@1.3.3](https://github.com/alexreardon/tiny-invariant#readme) - MIT
- [tinybench@2.9.0](https://github.com/tinylibs/tinybench#readme) - MIT
- [tinyexec@1.3.1](https://github.com/tinylibs/tinyexec#readme) - MIT
- [tinyglobby@0.2.17](https://superchupu.dev/tinyglobby) - MIT
- [tinyrainbow@2.0.0](https://github.com/tinylibs/tinyrainbow#readme) - MIT
- [tinyrainbow@3.1.1](https://github.com/tinylibs/tinyrainbow#readme) - MIT
- [tinyspy@4.0.4](https://github.com/tinylibs/tinyspy#readme) - MIT
- [tldts-core@7.4.8](https://github.com/remusao/tldts#readme) - MIT
- [tldts@7.4.8](https://github.com/remusao/tldts#readme) - MIT
- [to-regex-range@5.0.1](https://github.com/micromatch/to-regex-range) - MIT
- [tough-cookie@6.0.2](https://github.com/salesforce/tough-cookie) - BSD-3-Clause
- [tr46@5.1.1](https://github.com/jsdom/tr46#readme) - MIT
- [tr46@6.0.0](https://github.com/jsdom/tr46#readme) - MIT
- [ts-api-utils@2.5.0](https://github.com/JoshuaKGoldberg/ts-api-utils#readme) - MIT
- [ts-dedent@2.3.0](https://github.com/tamino-martinius/node-ts-dedent#readme) - MIT
- [tsconfig-paths-webpack-plugin@4.2.0](https://github.com/dividab/tsconfig-paths-webpack-plugin#readme) - MIT
- [tsconfig-paths@4.2.0](https://github.com/dividab/tsconfig-paths#readme) - MIT
- [tslib@1.14.1](https://www.typescriptlang.org/) - 0BSD
- [tslib@2.8.1](https://www.typescriptlang.org/) - 0BSD
- [tsx@4.23.1](https://tsx.hirok.io) - MIT
- [tsyringe@4.10.0](https://github.com/Microsoft/tsyringe#readme) - MIT
- [type-check@0.4.0](https://github.com/gkz/type-check) - MIT
- [type-fest@5.8.0](https://github.com/sindresorhus/type-fest#readme) - (MIT OR CC0-1.0)
- [typed-array-buffer@1.0.3](https://github.com/inspect-js/typed-array-buffer#readme) - MIT
- [typed-array-byte-length@1.0.3](https://github.com/inspect-js/typed-array-byte-length#readme) - MIT
- [typed-array-byte-offset@1.0.4](https://github.com/inspect-js/typed-array-byte-offset#readme) - MIT
- [typed-array-length@1.0.8](https://github.com/inspect-js/typed-array-length#readme) - MIT
- [typescript-eslint@8.65.0](https://typescript-eslint.io/packages/typescript-eslint) - MIT
- [typescript@5.9.3](https://www.typescriptlang.org/) - Apache-2.0
- [uglify-js@3.19.3](https://github.com/mishoo/UglifyJS#readme) - BSD-2-Clause
- [unbash@4.0.4](https://github.com/webpro-nl/unbash#readme) - ISC
- [unbox-primitive@1.1.0](https://github.com/ljharb/unbox-primitive#readme) - MIT
- [undici-types@7.18.2](https://undici.nodejs.org) - MIT
- [undici@7.30.1](https://undici.nodejs.org) - MIT
- [unplugin@2.3.11](https://unplugin.unjs.io) - MIT
- [unrs-resolver@1.12.2](https://github.com/unrs/unrs-resolver) - MIT
- [until-async@3.0.2](https://github.com/kettanaito/until-async) - MIT
- [update-browserslist-db@1.2.3](https://github.com/browserslist/update-db#readme) - MIT
- [uri-js@4.4.1](https://github.com/garycourt/uri-js) - BSD-2-Clause
- [use-sync-external-store@1.6.0](https://github.com/react/react#readme) - MIT
- [use-sync-external-store@1.7.0](https://github.com/react/react#readme) - MIT
- [vite@7.3.7](https://vite.dev) - MIT
- [vitest@4.1.12](https://vitest.dev) - MIT
- [w3c-keyname@2.2.8](https://github.com/marijnh/w3c-keyname#readme) - MIT
- [w3c-xmlserializer@5.0.0](https://github.com/jsdom/w3c-xmlserializer#readme) - MIT
- [walk-up-path@4.0.0](https://github.com/isaacs/walk-up-path#readme) - ISC
- [watskeburt@4.2.3](https://github.com/sverweij/watskeburt) - MIT
- [webidl-conversions@7.0.0](https://github.com/jsdom/webidl-conversions#readme) - BSD-2-Clause
- [webidl-conversions@8.0.1](https://github.com/jsdom/webidl-conversions#readme) - BSD-2-Clause
- [webpack-virtual-modules@0.6.2](https://github.com/sysgears/webpack-virtual-modules#readme) - MIT
- [whatwg-mimetype@5.0.0](https://github.com/jsdom/whatwg-mimetype#readme) - MIT
- [whatwg-url@14.2.0](https://github.com/jsdom/whatwg-url#readme) - MIT
- [whatwg-url@16.0.1](https://github.com/jsdom/whatwg-url#readme) - MIT
- [which-boxed-primitive@1.1.1](https://github.com/inspect-js/which-boxed-primitive#readme) - MIT
- [which-builtin-type@1.2.1](https://github.com/inspect-js/which-builtin-type#readme) - MIT
- [which-collection@1.0.2](https://github.com/inspect-js/which-collection#readme) - MIT
- [which-module@2.0.1](https://github.com/nexdrew/which-module#readme) - ISC
- [which-typed-array@1.1.22](https://github.com/inspect-js/which-typed-array#readme) - MIT
- [which@2.0.2](https://github.com/isaacs/node-which#readme) - ISC
- [why-is-node-running@2.3.0](https://github.com/mafintosh/why-is-node-running) - MIT
- [word-wrap@1.2.5](https://github.com/jonschlinkert/word-wrap) - MIT
- [wordwrap@1.0.0](https://github.com/substack/node-wordwrap#readme) - MIT
- [wrap-ansi@6.2.0](https://github.com/chalk/wrap-ansi#readme) - MIT
- [wrap-ansi@7.0.0](https://github.com/chalk/wrap-ansi#readme) - MIT
- [ws@8.23.1](https://github.com/websockets/ws) - MIT
- [wsl-utils@0.1.0](https://github.com/sindresorhus/wsl-utils#readme) - MIT
- [xdg-app-paths@5.5.1](https://github.com/rivy/js.xdg-app-paths#readme) - MIT
- [xdg-portable@7.3.0](https://github.com/rivy/js.xdg-portable#readme) - MIT
- [xml-name-validator@5.0.0](https://github.com/jsdom/xml-name-validator#readme) - Apache-2.0
- [xmlchars@2.2.0](https://github.com/lddubeau/xmlchars#readme) - MIT
- [xtend@4.0.2](https://github.com/Raynos/xtend) - MIT
- [y18n@4.0.3](https://github.com/yargs/y18n) - ISC
- [y18n@5.0.8](https://github.com/yargs/y18n) - ISC
- [yallist@3.1.1](https://github.com/isaacs/yallist#readme) - ISC
- [yaml@1.10.3](https://eemeli.org/yaml/) - ISC
- [yaml@2.9.0](https://eemeli.org/yaml/) - ISC
- [yargs-parser@18.1.3](https://github.com/yargs/yargs-parser#readme) - ISC
- [yargs-parser@21.1.1](https://github.com/yargs/yargs-parser#readme) - ISC
- [yargs@15.4.1](https://yargs.js.org/) - MIT
- [yargs@17.7.3](https://yargs.js.org/) - MIT
- [yocto-queue@0.1.0](https://github.com/sindresorhus/yocto-queue#readme) - MIT
- [zod-validation-error@3.5.4](https://github.com/causaly/zod-validation-error#readme) - MIT
- [zod-validation-error@4.0.2](https://github.com/causaly/zod-validation-error#readme) - MIT
- [zod@3.25.76](https://zod.dev) - MIT
- [zod@4.6.7](https://zod.dev) - MIT
