/**
 * The deployment owner can suspend GB2 by setting BRAIN_GB2_STOP=1.
 * Changing deployment configuration restarts Brain. The project and its
 * research history remain available. Test databases opt in explicitly.
 */
export function systemCommercialDiscoveryEnabled(): boolean {
  return process.env['BRAIN_GB2_STOP'] !== '1' &&
    (process.env['NODE_ENV'] !== 'test' || process.env['BRAIN_GB2_TEST_ENABLE'] === '1');
}
