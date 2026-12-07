package com.gathin.cameratest;

import android.graphics.SurfaceTexture;
import android.opengl.*;
import android.os.*;
import android.view.Surface;
import java.io.IOException;
import java.nio.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;

/** Off-screen, newest-frame-only consumer. No UI window or recording is needed. */
final class LiveFrameSource implements AutoCloseable {
    static final int WIDTH=320,HEIGHT=180;
    static final class Frame {
        final int[] pixels;final long receivedAt,wallTime,sequence;
        Frame(int[] pixels,long receivedAt,long wallTime,long sequence){this.pixels=pixels;this.receivedAt=receivedAt;this.wallTime=wallTime;this.sequence=sequence;}
    }
    private final HandlerThread thread=new HandlerThread("VintLens live frames",android.os.Process.THREAD_PRIORITY_BACKGROUND);
    private final Handler handler;
    private final AtomicReference<Frame> latest=new AtomicReference<>();
    private final float[] matrix=new float[16];
    private final ByteBuffer rgba=ByteBuffer.allocateDirect(WIDTH*HEIGHT*4).order(ByteOrder.nativeOrder());
    private final FloatBuffer vertices=ByteBuffer.allocateDirect(16*4).order(ByteOrder.nativeOrder()).asFloatBuffer();
    private EGLDisplay display=EGL14.EGL_NO_DISPLAY;
    private EGLContext context=EGL14.EGL_NO_CONTEXT;
    private EGLSurface target=EGL14.EGL_NO_SURFACE;
    private SurfaceTexture texture;
    private volatile Surface surface;
    private int textureId,program,position,uv,transform,sampler;
    private long sampledAt,lastTextureTimestamp=Long.MIN_VALUE;
    private volatile long lastFrameAt,received,sampled,replaced,throttled;
    private volatile int intervalMs;
    private volatile boolean closed,failed;
    private volatile String failure="";
    LiveFrameSource(int intervalMs)throws IOException{
        this.intervalMs=Math.max(250,intervalMs);
        vertices.put(new float[]{-1,-1,0,0,1,-1,1,0,-1,1,0,1,1,1,1,1}).position(0);
        thread.start();handler=new Handler(thread.getLooper());
        FutureTask<Void> init=new FutureTask<>(()->{if(!closed)initialize();return null;});
        handler.post(init);
        try{init.get(5,TimeUnit.SECONDS);if(surface==null)throw new IOException("No offscreen surface");}
        catch(Exception e){init.cancel(false);close();if(e instanceof InterruptedException)Thread.currentThread().interrupt();throw new IOException("Offscreen frame setup failed",e);}
    }
    Surface surface(){return surface;}
    Frame take(){return latest.getAndSet(null);}
    long lastFrameAt(){return lastFrameAt;}
    long received(){return received;}
    long sampled(){return sampled;}
    long replaced(){return replaced;}
    long throttled(){return throttled;}
    int intervalMs(){return intervalMs;}
    void intervalMs(int value){intervalMs=Math.max(250,Math.min(2000,value));}
    boolean failed(){return failed;}
    String failure(){return failure;}
    private void initialize(){
        display=EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] versions=new int[2];require(display!=EGL14.EGL_NO_DISPLAY&&EGL14.eglInitialize(display,versions,0,versions,1),"EGL display");
        EGLConfig[] configs=new EGLConfig[1];int[] count=new int[1];
        int[] attrs={EGL14.EGL_RENDERABLE_TYPE,EGL14.EGL_OPENGL_ES2_BIT,EGL14.EGL_SURFACE_TYPE,EGL14.EGL_PBUFFER_BIT,EGL14.EGL_RED_SIZE,8,EGL14.EGL_GREEN_SIZE,8,EGL14.EGL_BLUE_SIZE,8,EGL14.EGL_ALPHA_SIZE,8,EGL14.EGL_NONE};
        require(EGL14.eglChooseConfig(display,attrs,0,configs,0,1,count,0)&&count[0]>0,"EGL config");
        context=EGL14.eglCreateContext(display,configs[0],EGL14.EGL_NO_CONTEXT,new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION,2,EGL14.EGL_NONE},0);
        require(context!=EGL14.EGL_NO_CONTEXT,"EGL context");
        target=EGL14.eglCreatePbufferSurface(display,configs[0],new int[]{EGL14.EGL_WIDTH,WIDTH,EGL14.EGL_HEIGHT,HEIGHT,EGL14.EGL_NONE},0);
        require(target!=EGL14.EGL_NO_SURFACE&&EGL14.eglMakeCurrent(display,target,target,context),"EGL pbuffer");
        int[] ids=new int[1];GLES20.glGenTextures(1,ids,0);textureId=ids[0];require(textureId!=0,"External texture");
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,textureId);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MIN_FILTER,GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_MAG_FILTER,GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_WRAP_S,GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,GLES20.GL_TEXTURE_WRAP_T,GLES20.GL_CLAMP_TO_EDGE);
        int vs=shader(GLES20.GL_VERTEX_SHADER,"attribute vec2 aPosition;attribute vec2 aUv;uniform mat4 uTransform;varying vec2 vUv;void main(){gl_Position=vec4(aPosition,0.0,1.0);vUv=(uTransform*vec4(aUv,0.0,1.0)).xy;}");
        int fs=shader(GLES20.GL_FRAGMENT_SHADER,"#extension GL_OES_EGL_image_external : require\nprecision mediump float;varying vec2 vUv;uniform samplerExternalOES uTexture;void main(){gl_FragColor=texture2D(uTexture,vUv);}");
        program=GLES20.glCreateProgram();GLES20.glAttachShader(program,vs);GLES20.glAttachShader(program,fs);GLES20.glLinkProgram(program);
        int[] ok=new int[1];GLES20.glGetProgramiv(program,GLES20.GL_LINK_STATUS,ok,0);GLES20.glDeleteShader(vs);GLES20.glDeleteShader(fs);require(ok[0]==GLES20.GL_TRUE,"GL program");
        position=GLES20.glGetAttribLocation(program,"aPosition");uv=GLES20.glGetAttribLocation(program,"aUv");transform=GLES20.glGetUniformLocation(program,"uTransform");sampler=GLES20.glGetUniformLocation(program,"uTexture");
        require(position>=0&&uv>=0&&transform>=0&&sampler>=0,"GL shader fields");
        texture=new SurfaceTexture(textureId);texture.setDefaultBufferSize(WIDTH,HEIGHT);
        surface=new Surface(texture);
        texture.setOnFrameAvailableListener(this::onFrame,handler);
    }
    private static int shader(int type,String code){
        int id=GLES20.glCreateShader(type);GLES20.glShaderSource(id,code);GLES20.glCompileShader(id);
        int[] ok=new int[1];GLES20.glGetShaderiv(id,GLES20.GL_COMPILE_STATUS,ok,0);
        if(ok[0]!=GLES20.GL_TRUE){GLES20.glDeleteShader(id);throw new IllegalStateException("GL shader unavailable");}
        return id;
    }
    private static void require(boolean ok,String label){if(!ok)throw new IllegalStateException(label);}
    private void onFrame(SurfaceTexture st){
        if(closed||failed)return;
        try{
            st.updateTexImage();long stamp=st.getTimestamp();long now=SystemClock.elapsedRealtime();
            if(stamp!=0&&stamp==lastTextureTimestamp)return;
            lastTextureTimestamp=stamp;received++;lastFrameAt=now;
            if(sampledAt!=0&&now-sampledAt<intervalMs){throttled++;return;}
            st.getTransformMatrix(matrix);
            GLES20.glViewport(0,0,WIDTH,HEIGHT);GLES20.glUseProgram(program);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0);GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,textureId);
            GLES20.glUniform1i(sampler,0);GLES20.glUniformMatrix4fv(transform,1,false,matrix,0);
            vertices.position(0);GLES20.glVertexAttribPointer(position,2,GLES20.GL_FLOAT,false,16,vertices);GLES20.glEnableVertexAttribArray(position);
            vertices.position(2);GLES20.glVertexAttribPointer(uv,2,GLES20.GL_FLOAT,false,16,vertices);GLES20.glEnableVertexAttribArray(uv);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP,0,4);
            rgba.clear();GLES20.glReadPixels(0,0,WIDTH,HEIGHT,GLES20.GL_RGBA,GLES20.GL_UNSIGNED_BYTE,rgba);
            require(GLES20.glGetError()==GLES20.GL_NO_ERROR,"GL frame read");
            int[] pixels=new int[WIDTH*HEIGHT];
            for(int y=0;y<HEIGHT;y++)for(int x=0;x<WIDTH;x++){
                int i=((HEIGHT-1-y)*WIDTH+x)*4;
                pixels[y*WIDTH+x]=0xff000000|((rgba.get(i)&255)<<16)|((rgba.get(i+1)&255)<<8)|(rgba.get(i+2)&255);
            }
            sampledAt=now;long seq=++sampled;
            if(!closed&&latest.getAndSet(new Frame(pixels,now,System.currentTimeMillis(),seq))!=null)replaced++;
        }catch(RuntimeException|LinkageError e){failed=true;failure="Offscreen decoder frame failed ("+e.getClass().getSimpleName()+")";latest.set(null);}
    }
    @Override public void close(){
        if(closed)return;closed=true;latest.set(null);
        handler.post(()->{try{
            if(texture!=null){texture.setOnFrameAvailableListener(null);if(surface!=null)surface.release();surface=null;texture.release();texture=null;}
            if(program!=0)GLES20.glDeleteProgram(program);
            if(textureId!=0)GLES20.glDeleteTextures(1,new int[]{textureId},0);
            if(display!=EGL14.EGL_NO_DISPLAY){
                EGL14.eglMakeCurrent(display,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_SURFACE,EGL14.EGL_NO_CONTEXT);
                if(target!=EGL14.EGL_NO_SURFACE)EGL14.eglDestroySurface(display,target);
                if(context!=EGL14.EGL_NO_CONTEXT)EGL14.eglDestroyContext(display,context);
                EGL14.eglReleaseThread();EGL14.eglTerminate(display);
            }
        }finally{thread.quitSafely();}});
    }
}
