// Public CoreScope servers people can pick from. None is ever set for you: Scope starts with no server.
// Each was checked on 24 Dec 2026 to share a live feed, packet routes, code lookups and reach reports.
export const SERVERS = [
  ['Australia', 'EastMesh', 'core.eastmesh.au'],
  ['Belgium', 'ON8AR', 'analyzer.on8ar.eu'],
  ['Czechia', 'MeshCore CZ', 'analyzer.meshcore.cz'],
  ['Germany (Rhineland)', 'Mesh Rheinland', 'corescope.meshrheinland.de'],
  ['United Kingdom', 'NE Mesh', 'corescope.nemesh.uk'],
  ['USA: Chicago', 'Chicagoland Mesh', 'corescope.chicagolandmesh.org'],
  ['USA: Northern California', 'SacMesh', 'scope.sacmesh.org'],
].map(([area, name, host]) => ({ area, name, url: `wss://${host}/ws` }));
