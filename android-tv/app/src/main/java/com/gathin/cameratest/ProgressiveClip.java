package com.gathin.cameratest;

import android.content.Context;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;

@androidx.media3.common.util.UnstableApi
final class ProgressiveClip {
    private static final OkHttpClient HTTP=new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(10,TimeUnit.SECONDS).readTimeout(15,TimeUnit.SECONDS).build();
    private ProgressiveClip(){}
    static ExoPlayer create(Context context,boolean preview){
        return create(context,preview,false);
    }
    static ExoPlayer create(Context context,boolean preview,boolean softwareVideoOnly){
        androidx.media3.exoplayer.DefaultRenderersFactory renderers=new androidx.media3.exoplayer.DefaultRenderersFactory(context);
        if(softwareVideoOnly){
            renderers.setMediaCodecSelector((mimeType,secure,tunneling)->{
                java.util.List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> codecs=
                    androidx.media3.exoplayer.mediacodec.MediaCodecSelector.DEFAULT.getDecoderInfos(mimeType,secure,tunneling);
                if(!MimeTypes.isVideo(mimeType))return codecs;
                java.util.List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> software=new java.util.ArrayList<>();
                for(androidx.media3.exoplayer.mediacodec.MediaCodecInfo codec:codecs){
                    if(codec.softwareOnly)software.add(codec);
                }
                return software;
            });
        }
        DefaultLoadControl.Builder buffers=new DefaultLoadControl.Builder()
            .setBufferDurationsMs(preview?3000:5000,preview?8000:15000,750,1500);
        if(preview)buffers.setTargetBufferBytes(2*1024*1024).setPrioritizeTimeOverSizeThresholds(false);
        DefaultLoadControl load=buffers.build();
        ExoPlayer player=new ExoPlayer.Builder(context,renderers).setLoadControl(load).build();
        if(preview){
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO,true).build());
            player.setVolume(0f);
        }
        return player;
    }
    static void setSource(ExoPlayer player,String url){
        if(EventClip.trusted(url)==null)throw new IllegalArgumentException("Unsupported recording link");
        MediaItem item=new MediaItem.Builder().setUri(url).setMimeType(MimeTypes.VIDEO_MP4).build();
        player.setMediaSource(new ProgressiveMediaSource.Factory(new OkHttpDataSource.Factory(HTTP)).createMediaSource(item));
    }
    static boolean accessFailure(Throwable error){
        for(Throwable t=error;t!=null;t=t.getCause()){
            if(t instanceof javax.net.ssl.SSLException)return true;
            if(t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException){
                int code=((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)t).responseCode;
                if(code==401||code==403||code==404||code==429||(code>=300&&code<400))return true;
            }
        }
        return false;
    }
}
