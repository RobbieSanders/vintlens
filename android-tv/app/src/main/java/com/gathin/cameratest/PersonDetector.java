package com.gathin.cameratest;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.os.SystemClock;
import java.util.ArrayList;
import java.util.List;
import android.content.ComponentName;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

final class PersonDetector implements AutoCloseable {
    private final Context context;
    private final CountDownLatch connected=new CountDownLatch(1);
    private volatile Messenger remote;
    private volatile CountDownLatch pending;
    private volatile boolean dead,closed;
    private boolean bound;
    private final ServiceConnection connection=new ServiceConnection(){
        @Override public void onServiceConnected(ComponentName name,IBinder binder){if(!closed)remote=new Messenger(binder);connected.countDown();}
        @Override public void onServiceDisconnected(ComponentName name){failed();}
        @Override public void onBindingDied(ComponentName name){failed();}
        @Override public void onNullBinding(ComponentName name){failed();}
    };
    private void failed(){dead=true;remote=null;connected.countDown();CountDownLatch wait=pending;if(wait!=null)wait.countDown();}
    PersonDetector(Context context)throws IOException{
        this.context=context.getApplicationContext();
        if(Looper.myLooper()==Looper.getMainLooper())throw new IOException("AI must run off the UI thread");
        try{
            bound=this.context.bindService(new Intent(this.context,PersonAiService.class),connection,Context.BIND_AUTO_CREATE);
            if(!bound||!connected.await(10000L,TimeUnit.MILLISECONDS)||remote==null||dead)throw new IOException("AI process could not start");
        }catch(InterruptedException e){Thread.currentThread().interrupt();close();throw new IOException("AI startup interrupted",e);}
        catch(IOException|RuntimeException e){close();throw e;}
    }
    static final class Box {
        final RectF bounds;final int confidence;final String label;
        Box(RectF bounds,int confidence){this(bounds,confidence,"person");}
        Box(RectF bounds,int confidence,String label){this.bounds=new RectF(bounds);this.confidence=confidence;this.label=label!=null?label:"person";}
    }
    static final class Result{
        final List<Box> boxes;final int confidence;final long elapsedMs;final int rejected;final String validation,nightState;
        Result(List<Box> boxes,int confidence,long elapsedMs,int rejected,String validation,String nightState){this.boxes=boxes;this.confidence=confidence;this.elapsedMs=elapsedMs;this.rejected=rejected;this.validation=validation;this.nightState=nightState;}
        int[] annotate(int[] pixels,int width,int height){
            Bitmap b=Bitmap.createBitmap(pixels,width,height,Bitmap.Config.ARGB_8888).copy(Bitmap.Config.ARGB_8888,true);
            try{
                Canvas canvas=new Canvas(b);Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);p.setStrokeWidth(2f);p.setTextSize(12);
                for(Box box:boxes){
                    RectF r=new RectF(Math.max(0,box.bounds.left),Math.max(0,box.bounds.top),Math.min(width,box.bounds.right),Math.min(height,box.bounds.bottom));
                    if(r.width()<=0||r.height()<=0)continue;
                    int color="vehicle".equals(box.label)?0xffffd166:"animal".equals(box.label)?0xff7ce38b:0xff77ccff;
                    String prefix="vehicle".equals(box.label)?"Vehicle":"animal".equals(box.label)?"Animal":"Person";
                    p.setColor(color);p.setStyle(Paint.Style.STROKE);canvas.drawRect(r,p);p.setStyle(Paint.Style.FILL);
                    String label=prefix+" "+box.confidence+"%";float x=Math.min(Math.max(0,r.left),Math.max(0,width-p.measureText(label)-4));float y=Math.max(14,r.top);
                    canvas.drawRect(x,y-14,x+p.measureText(label)+4,y,p);p.setColor(Color.BLACK);canvas.drawText(label,x+2,y-3,p);
                }
                int[] out=new int[pixels.length];b.getPixels(out,0,width,0,0,width,height);return out;
            }finally{b.recycle();}
        }
    }
    Result detect(int[] pixels,int width,int height,float threshold,boolean night,String zone,String framing)throws IOException{
        return detect(pixels,width,height,threshold,night,zone,framing,true,false,false);
    }
    Result detect(int[] pixels,int width,int height,float threshold,boolean night,String zone,String framing,boolean detectPerson,boolean detectVehicle,boolean detectAnimal)throws IOException{
        if(dead||closed||remote==null)throw new IOException("AI process disconnected");
        CountDownLatch wait=new CountDownLatch(1);pending=wait;
        final Bundle[] result=new Bundle[1];
        Messenger reply=new Messenger(new Handler(Looper.getMainLooper(),message->{result[0]=message.getData();wait.countDown();return true;}));
        try{
            Message request=Message.obtain(null,PersonAiService.INFER);
            Bundle data=new Bundle();data.putIntArray("pixels",pixels);data.putInt("width",width);data.putInt("height",height);data.putFloat("threshold",threshold);data.putBoolean("night",night);data.putString("zone",zone);data.putString("framing",framing);
            data.putBoolean("detectPerson",detectPerson);data.putBoolean("detectVehicle",detectVehicle);data.putBoolean("detectAnimal",detectAnimal);
            request.setData(data);request.replyTo=reply;Messenger target=remote;
            if(target==null||dead)throw new IOException("AI process disconnected");
            target.send(request);
            if(!wait.await(15000L,TimeUnit.MILLISECONDS))throw new IOException("AI inference timed out");
            Bundle b=result[0];if(dead||b==null)throw new IOException("AI process crashed or disconnected");
            String error=b.getString("error");if(error!=null)throw new IOException(error);
            float[] coordinates=b.getFloatArray("boxes");int[] confidence=b.getIntArray("confidence");String[] labels=b.getStringArray("labels");
            if(coordinates==null||confidence==null||coordinates.length!=confidence.length*4||confidence.length>100)throw new IOException("Invalid AI response");
            List<Box> boxes=new ArrayList<>();
            for(int i=0;i<confidence.length;i++)boxes.add(new Box(new RectF(coordinates[i*4],coordinates[i*4+1],coordinates[i*4+2],coordinates[i*4+3]),confidence[i],labels!=null&&i<labels.length?labels[i]:"person"));
            return new Result(boxes,b.getInt("peak"),b.getLong("elapsed"),b.getInt("rejected"),b.getString("validation","No validation"),b.getString("nightState","Unknown"));
        }catch(android.os.RemoteException e){throw new IOException("AI process died",e);}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new IOException("AI inference interrupted",e);}
        finally{pending=null;}
    }
    @Override public void close(){if(closed)return;closed=true;failed();if(bound){bound=false;try{context.unbindService(connection);}catch(RuntimeException ignored){}}}
}
