// The upstream codec spreads its encoded fragments into a function call. Frame large
// snapshot collections in chunks so the JS argument limit cannot reject a board write.
// Leaf values, map keys, signed bytes and their ordering retain the upstream encoding.
import {cbor} from '@agentspaces/client';
export function encodeBoardSnapshot(value){
 const parts=[];let size=0;
 function add(bytes){size+=bytes.length;if(size>32*1024*1024)throw Error('Work board exceeds storage limit');parts.push(bytes);}
 function write(v){
  try{add(cbor.dumps(v));return;}catch(e){if(!(e instanceof RangeError)||!(/call stack/i.test(e.message)))throw e;}
  if(Array.isArray(v)){
   const n=v.length,h=n<24?Buffer.from([128+n]):n<256?Buffer.from([0x98,n]):n<65536?Buffer.from([0x99,n>>>8,n&255]):Buffer.from([0x9a,n>>>24,(n>>>16)&255,(n>>>8)&255,n&255]);add(h);
   for(let i=0;i<n;i+=128){const group=v.slice(i,i+128);
    // Keep the original definite-length array wrapper and append each group's payload.
    try{const bytes=cbor.dumps(group);add(bytes.subarray(group.length<24?1:2));}catch(e){if(!(e instanceof RangeError)||!(/call stack/i.test(e.message)))throw e;for(const x of group)write(x);}
   }
  }else if(v&&Object.getPrototypeOf(v)===Object.prototype){add(Buffer.from([0xbf]));for(const [k,x] of Object.entries(v)){add(cbor.dumps(k));write(x);}add(Buffer.from([0xff]));}
  else throw Error('Cannot serialize work board value');
 }
 write(value);return Buffer.concat(parts,size);
}
