import { readdirSync } from 'node:fs';

import type { ImportGlobFunction } from 'vite';
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test/server.js';
import { renderWithProviders } from '../test/render.js';
import { en } from '../i18n/en.js';
import salesLinkStories from './SalesLinks.stories.js';

declare global {
  interface ImportMeta {
    glob: ImportGlobFunction;
  }
}

const modules = import.meta.glob(['./**/*.stories.tsx', '../../../server/src/**/*.stories.tsx'], { eager: true });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

describe('Storybook stories', () => {
  it('renders the ordinary sales-link story without remote price or settings data', async () => {
    let requests = 0;
    server.use(
      http.get('/api/products/:productId/prices', () => { requests += 1; return HttpResponse.error(); }),
      http.get('/api/tenant/settings', () => { requests += 1; return HttpResponse.error(); }),
    );
    renderWithProviders(salesLinkStories.render());
    await waitFor(() => expect(screen.queryByText(en.studioEditor.checking)).not.toBeInTheDocument());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.salesLinks.save })).toBeEnabled();
    expect(requests).toBe(0);
  });

  it('loads every story module and validates its CSF exports', () => {
    const storyFiles = [
      ...readdirSync(import.meta.dirname, { recursive: true }),
      ...readdirSync(`${import.meta.dirname}/../../../server/src`, { recursive: true }),
    ]
      .filter((file): file is string => typeof file === 'string' && file.endsWith('.stories.tsx'));
    expect(Object.keys(modules).length).toBeGreaterThan(0);
    expect(Object.keys(modules)).toHaveLength(storyFiles.length);

    for (const [file, moduleValue] of Object.entries(modules)) {
      expect(isRecord(moduleValue), `${file} must export a module object`).toBe(true);
      if (!isRecord(moduleValue)) continue;
      const defaultExport = moduleValue.default;
      expect(isRecord(defaultExport), `${file} must have a default CSF export`).toBe(true);
      if (!isRecord(defaultExport)) continue;
      expect(
        'title' in defaultExport || 'component' in defaultExport,
        `${file} default export must declare title or component`,
      ).toBe(true);

      for (const [name, story] of Object.entries(moduleValue)) {
        if (name === 'default') continue;
        expect(isRecord(story), `${file}#${name} must be a CSF story object`).toBe(true);
      }
    }
  });

  it('keeps developer-facing titles, names and descriptions in ASCII English', () => {
    const expectAscii = (value: unknown, label: string) => {
      if (value !== undefined) {
        expect(typeof value, label).toBe('string');
        expect(value, label).toMatch(/^[\x21-\x7E\s]+$/u);
      }
    };

    for (const [file, moduleValue] of Object.entries(modules)) {
      if (!isRecord(moduleValue)) continue;
      for (const [name, entry] of Object.entries(moduleValue)) {
        expectAscii(name, `${file} export name`);
        if (!isRecord(entry)) continue;
        for (const field of ['title', 'name', 'storyName', 'description']) {
          expectAscii(entry[field], `${file}#${name}.${field}`);
        }
        const parameters = entry.parameters;
        const docs = isRecord(parameters) ? parameters.docs : undefined;
        const description = isRecord(docs) ? docs.description : undefined;
        if (isRecord(description)) {
          for (const [key, value] of Object.entries(description)) {
            expectAscii(value, `${file}#${name}.parameters.docs.description.${key}`);
          }
        } else {
          expectAscii(description, `${file}#${name}.parameters.docs.description`);
        }
      }
    }
  });
});
