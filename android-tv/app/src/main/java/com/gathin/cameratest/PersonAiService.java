package com.gathin.cameratest;

import android.app.Service;
import android.content.Intent;
import android.os.*;
import org.tensorflow.lite.DataType;
import org.tensorflow.lite.Interpreter;
import java.io.*;
import java.nio.*;
import java.util.*;

public final class PersonAiService extends Service {
    static final int INFER=1;
    private HandlerThread worker;
    private Messenger receiver;
    private Interpreter model;
    private int personClass,inputWidth,inputHeight,locations,classes,scores,count,maxResults;
    private final Map<Integer,String> classCategories=new HashMap<>();
    private ByteBuffer modelBuffer,input;
    @Override public void onCreate(){
        super.onCreate();worker=new HandlerThread("VintLens AI",android.os.Process.THREAD_PRIORITY_BACKGROUND);worker.start();
        receiver=new Messenger(new Handler(worker.getLooper(),message->{if(message.what==INFER)process(message);return true;}));
    }
    @Override public IBinder onBind(Intent intent){return receiver.getBinder();}
    private void initialize()throws IOException{
        if(model!=null)return;
        try(InputStream stream=getAssets().open("efficientdet-lite0.tflite");ByteArrayOutputStream bytes=new ByteArrayOutputStream()){
            byte[] buf=new byte[65536];int n;while((n=stream.read(buf))!=-1){bytes.write(buf,0,n);if(bytes.size()>30000000)throw new IOException("Model too large");}
            modelBuffer=ByteBuffer.allocateDirect(bytes.size()).order(ByteOrder.nativeOrder());modelBuffer.put(bytes.toByteArray());modelBuffer.rewind();
        }
        try(BufferedReader reader=new BufferedReader(new InputStreamReader(getAssets().open("person-class.txt"),java.nio.charset.StandardCharsets.UTF_8))){personClass=Integer.parseInt(reader.readLine().trim());}
        classCategories.clear();
        classCategories.put(personClass,"person");
        try(BufferedReader reader=new BufferedReader(new InputStreamReader(getAssets().open("labels.txt"),java.nio.charset.StandardCharsets.UTF_8))){
            String line;int idx=0;
            while((line=reader.readLine())!=null){
                String name=line.trim().toLowerCase(Locale.ROOT);
                if("person".equals(name))classCategories.put(idx,"person");
                else if("bicycle".equals(name)||"car".equals(name)||"motorcycle".equals(name)||"bus".equals(name)||"truck".equals(name))classCategories.put(idx,"vehicle");
                else if("bird".equals(name)||"cat".equals(name)||"dog".equals(name)||"horse".equals(name)||"sheep".equals(name)||"cow".equals(name)||"bear".equals(name))classCategories.put(idx,"animal");
                idx++;
            }
        }catch(IOException ignored){}
        int[] order=postprocessOrder(modelBuffer.duplicate().order(ByteOrder.LITTLE_ENDIAN));
        Interpreter candidate=new Interpreter(modelBuffer,new Interpreter.Options().setNumThreads(1).setUseNNAPI(false).setUseXNNPACK(false));
        try{
            candidate.allocateTensors();
            int[] shape=candidate.getInputTensor(0).shape();
            if(candidate.getInputTensorCount()!=1||shape.length!=4||shape[0]!=1||shape[3]!=3||candidate.getInputTensor(0).dataType()!=DataType.UINT8)throw new IOException("Unsupported model input");
            inputHeight=shape[1];inputWidth=shape[2];if(inputHeight!=320||inputWidth!=320)throw new IOException("Unexpected model resolution");
            if(candidate.getOutputTensorCount()!=4)throw new IOException("Unexpected AI outputs");
            locations=order[0];classes=order[1];scores=order[2];count=order[3];
            int[] boxShape=candidate.getOutputTensor(locations).shape();
            if(boxShape.length!=3||boxShape[0]!=1||boxShape[2]!=4||boxShape[1]<1||boxShape[1]>100)throw new IOException("Unsupported location tensor");
            maxResults=boxShape[1];
            for(int i:new int[]{classes,scores})if(!Arrays.equals(candidate.getOutputTensor(i).shape(),new int[]{1,maxResults}))throw new IOException("Unsupported class or score tensor");
            if(!Arrays.equals(candidate.getOutputTensor(count).shape(),new int[]{1}))throw new IOException("Unsupported detection count");
            for(int i=0;i<4;i++)if(candidate.getOutputTensor(i).dataType()!=DataType.FLOAT32)throw new IOException("Unsupported AI output data type");
            input=ByteBuffer.allocateDirect(inputWidth*inputHeight*3).order(ByteOrder.nativeOrder());model=candidate;
        }catch(IOException|RuntimeException e){candidate.close();throw e;}
    }
    private void process(Message message){
        Bundle reply=new Bundle();
        try{
            Bundle data=message.getData();int[] pixels=data.getIntArray("pixels");int width=data.getInt("width"),height=data.getInt("height");float threshold=data.getFloat("threshold");
            if(width!=320||height!=180||pixels==null||pixels.length!=width*height||!Float.isFinite(threshold)||threshold<0||threshold>1)throw new IOException("Invalid AI frame");
            initialize();
            long started=SystemClock.elapsedRealtime();
            PersonValidation.Enhancement enhanced=PersonValidation.enhance(pixels,width,height,data.getBoolean("night",false));
            pixels=enhanced.pixels;String zone=data.getString("zone","Full frame");
            PersonValidation.Framing framing=new PersonValidation.Framing(width,height,inputWidth,inputHeight,"Center zoom".equals(data.getString("framing","Full view")));
            input.clear();
            for(int y=0;y<inputHeight;y++){
                float sy=framing.sourceY(y);
                for(int x=0;x<inputWidth;x++){
                    if(!framing.content(x,y)){input.put((byte)114).put((byte)114).put((byte)114);continue;}
                    float sx=framing.sourceX(x);int x0=(int)sx,x1=Math.min(width-1,x0+1),y0=(int)sy,y1=Math.min(height-1,y0+1);float fx=sx-x0,fy=sy-y0;
                    int p00=pixels[y0*width+x0],p01=pixels[y0*width+x1],p10=pixels[y1*width+x0],p11=pixels[y1*width+x1];
                    for(int shift=16;shift>=0;shift-=8){
                        float top=((p00>>shift)&255)*(1-fx)+((p01>>shift)&255)*fx;
                        float bottom=((p10>>shift)&255)*(1-fx)+((p11>>shift)&255)*fx;
                        input.put((byte)Math.round(top*(1-fy)+bottom*fy));
                    }
                }
            }
            input.rewind();
            float[][][] boxes=new float[1][maxResults][4];float[][] category=new float[1][maxResults],confidence=new float[1][maxResults];float[] number=new float[1];
            Map<Integer,Object> outputs=new HashMap<>();outputs.put(locations,boxes);outputs.put(classes,category);outputs.put(scores,confidence);outputs.put(count,number);
            model.runForMultipleInputsOutputs(new Object[]{input},outputs);
            boolean detectPerson=data.getBoolean("detectPerson",true),detectVehicle=data.getBoolean("detectVehicle",false),detectAnimal=data.getBoolean("detectAnimal",false);
            if(!detectPerson&&!detectVehicle&&!detectAnimal)detectPerson=true;
            ArrayList<Float> coords=new ArrayList<>();ArrayList<Integer> accepted=new ArrayList<>();ArrayList<String> labelsOut=new ArrayList<>();int peak=0,rejected=0;String validation="No object candidate";
            int total=Math.min(maxResults,Math.max(0,(int)number[0]));
            ArrayList<float[]> otherBoxes=new ArrayList<>();
            for(int i=0;i<total;i++){
                float score=confidence[0][i],label=category[0][i];if(!Float.isFinite(score)||!Float.isFinite(label)||score<0.25f)continue;
                String kind=classCategories.get(Math.round(label));
                boolean enabled=kind!=null&&(("person".equals(kind)&&detectPerson)||("vehicle".equals(kind)&&detectVehicle)||("animal".equals(kind)&&detectAnimal));
                if(!enabled){
                    float[] b=boxes[0][i];
                    if(Float.isFinite(b[0])&&Float.isFinite(b[1])&&Float.isFinite(b[2])&&Float.isFinite(b[3]))otherBoxes.add(new float[]{b[1],b[0],b[3],b[2],score});
                }
            }
            for(int i=0;i<total;i++){
                float score=confidence[0][i],label=category[0][i];if(!Float.isFinite(score)||!Float.isFinite(label))continue;
                String kind=classCategories.get(Math.round(label));
                if(kind==null)continue;
                if(("person".equals(kind)&&!detectPerson)||("vehicle".equals(kind)&&!detectVehicle)||("animal".equals(kind)&&!detectAnimal))continue;
                float[] b=boxes[0][i];
                if(PersonValidation.suppressedByOtherClass(b[1],b[0],b[3],b[2],score,otherBoxes)){rejected++;if(accepted.isEmpty())validation="Rejected non-target object";continue;}
                int pct=Math.max(0,Math.min(100,Math.round(score*100)));peak=Math.max(peak,pct);
                if(score<threshold){if(accepted.isEmpty()&&rejected==0)validation="Below confidence threshold";continue;}
                PersonValidation.Box candidate=framing.map(b[1],b[0],b[3],b[2],pct);
                String reason=candidate==null?"Rejected padding or oversized analysis region":PersonValidation.reject(candidate,zone,kind);
                if(reason!=null){rejected++;validation=reason;continue;}
                float x1=clip(candidate.left)*width,y1=clip(candidate.top)*height,x2=clip(candidate.right)*width,y2=clip(candidate.bottom)*height;
                coords.add(x1);coords.add(y1);coords.add(x2);coords.add(y2);accepted.add(pct);labelsOut.add(kind);
            }
            float[] flattened=new float[coords.size()];int[] percentages=new int[accepted.size()];String[] labelArray=labelsOut.toArray(new String[0]);
            for(int i=0;i<flattened.length;i++)flattened[i]=coords.get(i);for(int i=0;i<percentages.length;i++)percentages[i]=accepted.get(i);
            if(!accepted.isEmpty())validation="Valid shape"+(rejected>0?" · "+rejected+" other box(es) rejected":"");
            reply.putInt("rejected",rejected);reply.putString("validation",validation);reply.putString("nightState",enhanced.applied?"Night enhancement on":data.getBoolean("night",false)?"Standard color input":"Night enhancement off");
            reply.putFloatArray("boxes",flattened);reply.putIntArray("confidence",percentages);reply.putStringArray("labels",labelArray);reply.putInt("peak",peak);reply.putLong("elapsed",SystemClock.elapsedRealtime()-started);
        }catch(Exception|LinkageError e){reply.putString("error","Interpreter: "+e.getClass().getSimpleName());if(model!=null){try{model.close();}catch(RuntimeException ignored){}model=null;}}
        try{if(message.replyTo!=null){Message response=Message.obtain(null,INFER);response.setData(reply);message.replyTo.send(response);}}catch(RemoteException ignored){}
    }
    private static float clip(float x){return Math.max(0f,Math.min(1f,x));}

    private static int field(ByteBuffer b,int table,int field){
        int v=table-b.getInt(table),length=b.getShort(v)&65535,slot=4+field*2;
        if(slot>=length)return 0;int offset=b.getShort(v+slot)&65535;return offset==0?0:table+offset;
    }
    private static int vector(ByteBuffer b,int table,int field){
        int f=field(b,table,field);if(f==0)throw new IllegalArgumentException("Missing model vector");return f+b.getInt(f);
    }
    private static int tableAt(ByteBuffer b,int vector,int i){int p=vector+4+i*4;return p+b.getInt(p);}
    private static int scalar(ByteBuffer b,int table,int slot){int f=field(b,table,slot);return f==0?0:b.getInt(f);}
    private static String string(ByteBuffer b,int table,int slot){
        int f=field(b,table,slot);if(f==0)return "";int p=f+b.getInt(f),len=b.getInt(p);if(len<0||len>1024)return "";
        byte[] data=new byte[len];for(int i=0;i<len;i++)data[i]=b.get(p+4+i);
        return new String(data,java.nio.charset.StandardCharsets.UTF_8);
    }
    static int[] postprocessOrder(ByteBuffer b)throws IOException{
        try{
            int root=b.getInt(0),codes=vector(b,root,1),graphs=vector(b,root,2),graph=tableAt(b,graphs,0);
            int outputs=vector(b,graph,2),ops=vector(b,graph,3);
            if(b.getInt(outputs)!=4)throw new IOException("Expected four model outputs");
            for(int i=0;i<b.getInt(ops);i++){
                int op=tableAt(b,ops,i),index=scalar(b,op,0);if(index<0||index>=b.getInt(codes))throw new IOException("Invalid opcode");
                if(!"TFLite_Detection_PostProcess".equals(string(b,tableAt(b,codes,index),1)))continue;
                int out=vector(b,op,2);if(b.getInt(out)!=4)throw new IOException("Unexpected postprocess output count");
                int[] result=new int[4];Arrays.fill(result,-1);
                for(int k=0;k<4;k++)for(int j=0;j<4;j++)if(b.getInt(out+4+k*4)==b.getInt(outputs+4+j*4))result[k]=j;
                for(int k:result)if(k<0)throw new IOException("Postprocess output mapping not found");return result;
            }
            throw new IOException("Model detection postprocess unavailable");
        }catch(RuntimeException e){throw new IOException("Invalid model tensor mapping",e);}
    }
    @Override public void onDestroy(){
        if(worker!=null){new Handler(worker.getLooper()).post(()->{if(model!=null){try{model.close();}catch(RuntimeException ignored){}model=null;}modelBuffer=null;input=null;});worker.quitSafely();}
        super.onDestroy();
    }
}
