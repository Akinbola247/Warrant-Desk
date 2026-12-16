import { describe, expect, it } from 'vitest';
import { offerNode, type DeployedNode } from './nodeOffer.js';

const nodes: DeployedNode[] = [
  { address: 'G1', url: 'https://node-1.example' },
  { address: 'G2', url: 'https://node-2.example' },
  { address: 'G3', url: 'https://node-3.example' },
];

describe('offerNode', () => {
  it('gives each waiting custodian the next free node, in the order they were created', () => {
    expect(offerNode('a', ['a', 'b', 'c'], nodes, new Set())).toEqual({ ...nodes[0], seat: 1 });
    expect(offerNode('b', ['a', 'b', 'c'], nodes, new Set())).toEqual({ ...nodes[1], seat: 2 });
    expect(offerNode('c', ['a', 'b', 'c'], nodes, new Set())).toEqual({ ...nodes[2], seat: 3 });
  });

  it('skips a node another custodian has already activated', () => {
    expect(offerNode('b', ['b', 'c'], nodes, new Set(['G1']))).toEqual({ ...nodes[1], seat: 2 });
    expect(offerNode('c', ['b', 'c'], nodes, new Set(['G1']))).toEqual({ ...nodes[2], seat: 3 });
  });

  it('offers nothing once every node is taken', () => {
    expect(offerNode('d', ['d'], nodes, new Set(['G1', 'G2', 'G3']))).toBeNull();
  });
});
