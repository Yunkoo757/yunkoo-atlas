// Public vendor examples stay in the local QA cache. Reject any changed image
// before comparing a reviewed price or cropping the original chart viewport.
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'

const charts=[
  {index:3,name:'ibkr',symbol:'QQQ',frame:'5M',full:['470.72','470.80'],axis:['470.80'],crop:[8,21,616,199],
    url:'https://www.interactivebrokers.com/campus/wp-content/uploads/sites/2/2025/04/Picture1-21.png',sha:'952e6184e5a81bb58a862b1c0c88693d0028e1aa877ca011386fdb4b561721bd'},
  {index:5,name:'mt5-data',symbol:'EURUSD',frame:'30M',full:['1.09795'],
    url:'https://www.metatrader5.com/i/help/terminal/en/chart_precise_values.png',sha:'788a42214c02260244d72eb70952841749ae49de5dcbe5a8e5e3958545efc0f2'},
  {index:8,name:'oanda',symbol:'GBPUSD',frame:'8H',full:['1.27169','1.27186'],axis:['1.27169'],crop:[62,123,1094,260],
    url:'https://help.oanda.com/uk/en/Resources/Images/User%20guide%20for%20OANDA%20web/User%20guide%20for%20OANDA%20web%20platform_4.png',sha:'bade9eb895c128f1c35c289fe5a2e458bade639d8f35ccaf88bb59eedfdf0332'},
]

export async function brokerChartExamples(page,variant) {
  const cache='test-results/broker-review/originals'
  await mkdir(cache,{recursive:true})
  const examples=new Map()
  for(const source of charts){
    const file=join(cache,source.name+'.png')
    let bytes
    try {bytes=await readFile(file)} catch(error){
      if(error.code!=='ENOENT')throw error
      const response=await fetch(source.url,{signal:AbortSignal.timeout(30000)})
      if(!response.ok)throw Error(source.name+' HTTP '+response.status)
      bytes=Buffer.from(await response.arrayBuffer())
    }
    if(createHash('sha256').update(bytes).digest('hex')!==source.sha)throw Error(source.name+' 公开图已变化，请重新核对样本真值')
    await writeFile(file,bytes)
    const crop=variant==='axis'?source.crop:undefined
    const bitmap=await page.evaluate(async ({data,crop})=>{
      const img=new Image();img.src='data:image/png;base64,'+data;await img.decode()
      const [x,y,width,height]=crop??[0,0,img.naturalWidth,img.naturalHeight]
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
      canvas.getContext('2d').drawImage(img,x,y,width,height,0,0,width,height)
      return {png:crop?canvas.toDataURL('image/png').split(',')[1]:data,jpeg:canvas.toDataURL('image/jpeg',0.82)}
    },{data:bytes.toString('base64'),crop})
    examples.set(source.index,{...bitmap,symbol:source.symbol,frame:source.frame,quotes:crop?source.axis:source.full})
  }
  return examples
}
