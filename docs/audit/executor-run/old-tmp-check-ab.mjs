import {readFileSync,writeFileSync} from 'node:fs';
import {judgeL1} from '../.drvport/platforms/d21x/tools/ab-judge.mjs';
const man=JSON.parse(readFileSync('tmp/cases-ab-manifest.json','utf8'));
const extra={
 dma:{ign:['^DMA memcpy 4096 bytes, speed .*$'],vol:['^DMA memcpy test:.*$','^DMA complete, callback.*$']},
 psadc:{ign:['^\\[PSADC\\]\\[I\\] ArtInChip PSADC loaded$'],vol:['^\\d+\\s+\\d+\\s+0\\.\\d+ V\\s+\\d+$']},
 tsen:{ign:[],vol:['^temp:.*$']},
 rtc:{ign:['^\\[I\\] hal_rtc_init\\(\\).*$','^\\[I\\] aic_rtc_native_init\\(\\).*$'],vol:['^aic /> \\[I\\] test_alarm_callback\\(\\).*$']},
 efuse:{ign:[],vol:[]},
 epwm:{ign:['^\\[EPWM\\]\\[I\\] ArtInChip EPWM loaded$'],vol:[]},
 pwm:{ign:['^\\[I\\] hal_pwm_init\\(\\).*$','^\\[PWM\\]\\[I\\] ArtInChip PWM loaded$'],vol:[]},
 spinand:{ign:['^qspi0 freq .*$','^find raw ID .*$','^Enabled BUF, .*$','^aic_spinand_native_init ok:.*$'],vol:[]},
 i2c:{ign:[],vol:[]},
 can:{ign:[],vol:['^(aic /> )?can0 received msg:$']},
};
let all=true;
const out=[];
for(const c of man){
 const x=extra[c.driver]; if(!x) throw new Error(c.driver);
 const a=readFileSync(`logs/ab-final/${c.driver}/${c.scenario}-a.log`,'utf8');
 const b=readFileSync(`logs/ab-final/${c.driver}/${c.scenario}-b.log`,'utf8');
 const common=['^\\[hub .*$','^aic />$'];
 const ign=[...common,`^${c.a.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`,`^${c.b.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`,'^rtt2los: .*$',...x.ign];
 const r=judgeL1(a,b,{ignorePatterns:ign,volatilePatterns:x.vol});
 console.log(c.driver,c.scenario,r.verdict,r.lines_a,r.lines_b,r.first_diff);
 out.push({driver:c.driver,scenario:c.scenario,a_log:`logs/ab-final/${c.driver}/${c.scenario}-a.log`,b_log:`logs/ab-final/${c.driver}/${c.scenario}-b.log`,l1:r.verdict,ignore_patterns:ign,volatile_patterns:x.vol,l2:'N/A',l3:'N/A',judge_log:'logs/ab-final/green-compare-judge.txt'});
 if(r.verdict!=='PASS') all=false;
}
writeFileSync('tmp/equivalence.json',JSON.stringify(out,null,2)+'\n');
if(all) console.log('ALL PASS');
console.log(JSON.stringify(out.slice(0,2),null,2));
