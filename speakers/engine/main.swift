import Foundation
import CoreML
import Darwin
struct Fail: Error, CustomStringConvertible { let description:String; init(_ s:String){description=s} }
struct Window:Decodable{let start:Double;let end:Double}
final class Engine {
 let pre:MLModel, model:MLModel
 init(_ dir:URL)throws {let cpu=MLModelConfiguration();cpu.computeUnits = .cpuOnly
 pre=try MLModel(contentsOf:dir.appendingPathComponent("CamPlusPreprocessor_v2.mlmodelc"),configuration:cpu)
 model=try MLModel(contentsOf:dir.appendingPathComponent("CamPlusPlus_v2.mlmodelc"),configuration:cpu)}
 func vector(_ raw:UnsafeBufferPointer<Float>)throws->[Float]?{
  guard raw.count >= 12000 && raw.count <= 30*16000 else{return nil}
  var energy=0.0;var voicedFrames=0
  for i in stride(from:0,to:raw.count,by:320){let stop=min(i+320,raw.count);var x=0.0;for j in i..<stop {let v=Double(raw[j]);guard v.isFinite else{return nil};x += v*v};energy += x;if x/Double(stop-i)>0.00001{voicedFrames += 1}}
  // No identity from near silence. This is only an energy guard, not speech/overlap detection.
  guard energy/Double(raw.count)>0.0000063 && voicedFrames>=16 else{return nil}
  let input=try MLMultiArray(shape:[1,NSNumber(value:raw.count)],dataType:.float32)
  let ip=input.dataPointer.assumingMemoryBound(to:Float.self);for i in 0..<raw.count {ip[i]=raw[i]*32768}
  let featOut=try pre.prediction(from:MLDictionaryFeatureProvider(dictionary:["waveform":MLFeatureValue(multiArray:input)]))
  guard let f=featOut.featureValue(for:"features")?.multiArrayValue, f.dataType == .float32, f.shape.count==3, f.shape[2].intValue==80 else{throw Fail("Unexpected preprocessor output")}
  let frames=f.shape[1].intValue;guard frames>0 else{return nil}
  f.withUnsafeMutableBytes{(buf:UnsafeMutableRawBufferPointer,strides:[Int]) in
    let z=buf.bindMemory(to:Float.self);for b in 0..<80{let off=b*strides[2]; var sum=0.0;for t in 0..<frames{sum += Double(z[t*strides[1]+off])};let mean=Float(sum/Double(frames));for t in 0..<frames{z[t*strides[1]+off] -= mean}}
  }
  let out=try model.prediction(from:MLDictionaryFeatureProvider(dictionary:["feats":MLFeatureValue(multiArray:f)]))
  guard let emb=out.featureValue(for:"embedding")?.multiArrayValue, emb.count==192 else{throw Fail("Unexpected embedding dimensions")}
  let v=(0..<emb.count).map{emb[$0].floatValue};let norm=sqrt(v.reduce(0.0){$0+Double($1)*Double($1)});guard norm.isFinite && norm>0.000001 else{return nil};return v.map{Float(Double($0)/norm)}
 }
}
func run()throws{
 let a=CommandLine.arguments;guard a.count==5 else{throw Fail("internal usage: engine MODEL RAW WINDOWS OUTPUT")}
 let windows=try JSONDecoder().decode([Window].self,from:Data(contentsOf:URL(fileURLWithPath:a[3])));guard windows.count<=100000 else{throw Fail("Too many windows")}
 let pcm=try Data(contentsOf:URL(fileURLWithPath:a[2]),options:.mappedIfSafe), engine=try Engine(URL(fileURLWithPath:a[1]));guard pcm.count%4==0 else{throw Fail("Invalid PCM data")}
 var rows:[[String:Any]]=[];rows.reserveCapacity(windows.count)
 try pcm.withUnsafeBytes{ (bytes:UnsafeRawBufferPointer) in
 let p=bytes.bindMemory(to:Float.self);let duration=Double(p.count)/16000.0
 for w in windows {var row:[String:Any]=["start":w.start,"end":w.end,"embedding":NSNull()]; if w.start>=0 && w.end>w.start && w.end<=duration+0.001 && w.end-w.start<=30 {let l=min(p.count,Int((w.start*16000).rounded())),r=min(p.count,Int((w.end*16000).rounded()));if r>l {if let v=try autoreleasepool(invoking:{try engine.vector(UnsafeBufferPointer(rebasing:p[l..<r]))}){row["embedding"]=v}}};rows.append(row)} }
 try JSONSerialization.data(withJSONObject:rows).write(to:URL(fileURLWithPath:a[4]),options:.atomic)
}
do{try run()}catch{FileHandle.standardError.write(Data("voice engine: \(error)\n".utf8));exit(1)}
