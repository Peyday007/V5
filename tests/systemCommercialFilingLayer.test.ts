import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/database.ts';
import { SYSTEM_COMMERCIAL_PROJECT_ID, SYSTEM_COMMERCIAL_PROJECT_SLUG } from '../server/domain/systemCommercialScope.ts';
import { createLayer, listLayers, provisionSystemCommercialFilingLayer } from '../server/repos/layers.ts';
import { createProject } from '../server/repos/projects.ts';
import { freshProject } from './helpers.ts';

async function dedicatedProject(slug = SYSTEM_COMMERCIAL_PROJECT_SLUG): Promise<string> {
  const project = await createProject({ name: 'Standing commercial research', slug });
  await getDb().run('UPDATE projects SET id = ? WHERE id = ?', [SYSTEM_COMMERCIAL_PROJECT_ID, project.id]);
  return SYSTEM_COMMERCIAL_PROJECT_ID;
}

beforeEach(async () => {
  await freshProject();
});

describe('the dedicated commercial filing layer', () => {
  it('creates one normal filing layer across repeated provisioning calls', async () => {
    const id = await dedicatedProject();
    await Promise.all([provisionSystemCommercialFilingLayer(id), provisionSystemCommercialFilingLayer(id)]);
    expect(await listLayers(id)).toMatchObject([{
      name: 'Commercial knowledge',
      slug: 'commercial-knowledge',
      orderIndex: 0,
      status: 'NOT_STARTED',
      statusSource: 'DERIVED',
    }]);
  });

  it('keeps the project’s existing filing layers', async () => {
    const id = await dedicatedProject();
    const existing = await createLayer({ projectId: id, name: 'Existing layer', orderIndex: 0 });
    await provisionSystemCommercialFilingLayer(id);
    expect(await listLayers(id)).toEqual([existing]);
  });

  it('rejects an unrelated project even if it uses the reserved slug', async () => {
    const project = await createProject({ name: 'Unrelated', slug: SYSTEM_COMMERCIAL_PROJECT_SLUG });
    await expect(provisionSystemCommercialFilingLayer(project.id)).rejects.toThrow('dedicated system project');
    expect(await listLayers(project.id)).toEqual([]);
  });

  it('rejects the reserved project ID if its slug does not match', async () => {
    const id = await dedicatedProject('other-project');
    await expect(provisionSystemCommercialFilingLayer(id)).rejects.toThrow('dedicated system project');
    expect(await listLayers(id)).toEqual([]);
  });
});
