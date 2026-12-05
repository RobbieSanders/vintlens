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
import org.tensorflow.lite.support.image.TensorImage;
import org.tensorflow.lite.support.label.Category;
import org.tensorflow.lite.task.vision.detector.Detection;
import org.tensorflow.lite.task.vision.detector.ObjectDetector;

final class PersonDetector implements AutoCloseable {
    private final ObjectDetector model;
    PersonDetector(Context context)throws java.io.IOException{
        ObjectDetector.ObjectDetectorOptions options=ObjectDetector.ObjectDetectorOptions.builder()
            .setNumThreads(2).setMaxResults(10).setScoreThreshold(0.25f)
            .setLabelAllowList(java.util.Collections.singletonList("person")).build();
        model=ObjectDetector.createFromFileAndOptions(context,"efficientdet-lite0.tflite",options);
    }
    static final class Box {
        final RectF bounds;final int confidence;
        Box(RectF bounds,int confidence){this.bounds=new RectF(bounds);this.confidence=confidence;}
    }
    static final class Result{
        final List<Box> boxes;final int confidence;final long elapsedMs;
        Result(List<Box> boxes,int confidence,long elapsedMs){this.boxes=boxes;this.confidence=confidence;this.elapsedMs=elapsedMs;}
        int[] annotate(int[] pixels,int width,int height){
            Bitmap b=Bitmap.createBitmap(pixels,width,height,Bitmap.Config.ARGB_8888).copy(Bitmap.Config.ARGB_8888,true);
            try{
                Canvas canvas=new Canvas(b);Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);p.setColor(0xff77ccff);p.setStrokeWidth(2f);p.setTextSize(12);
                for(Box box:boxes){
                    RectF r=new RectF(Math.max(0,box.bounds.left),Math.max(0,box.bounds.top),Math.min(width,box.bounds.right),Math.min(height,box.bounds.bottom));
                    if(r.width()<=0||r.height()<=0)continue;
                    p.setStyle(Paint.Style.STROKE);canvas.drawRect(r,p);p.setStyle(Paint.Style.FILL);
                    String label="Person "+box.confidence+"%";float x=Math.min(Math.max(0,r.left),Math.max(0,width-p.measureText(label)-4));float y=Math.max(14,r.top);
                    canvas.drawRect(x,y-14,x+p.measureText(label)+4,y,p);p.setColor(Color.BLACK);canvas.drawText(label,x+2,y-3,p);p.setColor(0xff77ccff);
                }
                int[] out=new int[pixels.length];b.getPixels(out,0,width,0,0,width,height);return out;
            }finally{b.recycle();}
        }
    }
    Result detect(int[] pixels,int width,int height,float threshold){
        Bitmap bitmap=Bitmap.createBitmap(pixels,width,height,Bitmap.Config.ARGB_8888);
        long start=SystemClock.elapsedRealtime();
        try{
            List<Box> boxes=new ArrayList<>();int peak=0;
            for(Detection detection:model.detect(TensorImage.fromBitmap(bitmap))){
                for(Category category:detection.getCategories()){
                    if(!"person".equalsIgnoreCase(category.getLabel()))continue;
                    int confidence=Math.round(category.getScore()*100);peak=Math.max(peak,confidence);
                    if(category.getScore()>=threshold)boxes.add(new Box(detection.getBoundingBox(),confidence));
                }
            }
            return new Result(boxes,peak,SystemClock.elapsedRealtime()-start);
        }finally{bitmap.recycle();}
    }
    @Override public void close(){try{model.close();}catch(RuntimeException ignored){}}
}
