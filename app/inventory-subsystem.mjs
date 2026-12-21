// Optional SSH subsystem. No input, dynamic commands, paths or device IDs.
import {observeProviderApps,providerDefinitions} from './provider-inventory.mjs';
const result=await observeProviderApps(providerDefinitions,{presenceOnly:true});
process.stdout.write(JSON.stringify(result)+'\n');
