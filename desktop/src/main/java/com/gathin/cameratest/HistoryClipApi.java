package com.gathin.cameratest;

import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import io.grpc.CallOptions;
import io.grpc.ManagedChannel;
import io.grpc.Metadata;
import io.grpc.MethodDescriptor;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.grpc.okhttp.OkHttpChannelBuilder;
import io.grpc.stub.ClientCalls;
import io.grpc.stub.MetadataUtils;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.TimeUnit;

final class HistoryClipApi {
    // Wire schema: public vivintpy proto/vivintpy/proto/beam.proto.
    private static final int MAX_RESPONSE=65536;
    private static final String METHOD="beam.Beam/GetLegacyHistoryClipURL";
    private static final MethodDescriptor.Marshaller<byte[]> BYTES=new MethodDescriptor.Marshaller<byte[]>(){
        public InputStream stream(byte[] value){return new ByteArrayInputStream(value);}
        public byte[] parse(InputStream stream){
            try(InputStream in=stream;ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] buffer=new byte[4096];int n;
                while((n=in.read(buffer))!=-1){
                    if(out.size()+n>MAX_RESPONSE)throw new IOException("Clip response too large");
                    out.write(buffer,0,n);
                }
                return out.toByteArray();
            }catch(IOException e){throw Status.INTERNAL.withDescription("Invalid clip response").asRuntimeException();}
        }
    };
    private static final MethodDescriptor<byte[],byte[]> LEGACY=MethodDescriptor.<byte[],byte[]>newBuilder()
        .setType(MethodDescriptor.MethodType.UNARY).setFullMethodName(METHOD)
        .setRequestMarshaller(BYTES).setResponseMarshaller(BYTES).build();

    static boolean validId(String id){
        return id!=null&&id.matches("[A-Za-z0-9_-]{1,128}");
    }
    static byte[] request(String historyId)throws IOException{
        if(!validId(historyId))throw new IOException("History identifier unavailable");
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        CodedOutputStream out=CodedOutputStream.newInstance(bytes);
        out.writeString(1,historyId);out.flush();
        return bytes.toByteArray();
    }
    static String response(byte[] bytes)throws IOException{
        if(bytes==null||bytes.length>MAX_RESPONSE)throw new IOException("Invalid clip service response");
        CodedInputStream in=CodedInputStream.newInstance(bytes);
        String url="";
        while(!in.isAtEnd()){
            int tag=in.readTag();
            if(tag==0)break;
            if(tag==18)url=in.readStringRequireUtf8();
            else if(!in.skipField(tag))throw new IOException("Invalid clip service response");
        }
        if(EventClip.trusted(url)==null)throw new IOException(url.isEmpty()?"Clip service returned no URL":"Clip service returned unsupported URL");
        return url;
    }
    private static final class Transport {
        static final ManagedChannel CHANNEL=OkHttpChannelBuilder.forAddress("grpc.vivintsky.com",50051).useTransportSecurity().idleTimeout(60,TimeUnit.SECONDS).maxInboundMessageSize(MAX_RESPONSE).build();
    }
    static String resolve(String accessToken,String historyId)throws Exception{
        if(accessToken==null||accessToken.isEmpty())throw new IOException("Vivint session unavailable");
        byte[] payload=request(historyId);
        ManagedChannel channel=Transport.CHANNEL;
        try{
            Metadata metadata=new Metadata();
            metadata.put(Metadata.Key.of("token",Metadata.ASCII_STRING_MARSHALLER),accessToken);
            byte[] result=ClientCalls.blockingUnaryCall(
                io.grpc.ClientInterceptors.intercept(channel,MetadataUtils.newAttachHeadersInterceptor(metadata)),
                LEGACY,CallOptions.DEFAULT.withDeadlineAfter(15,TimeUnit.SECONDS),payload);
            return response(result);
        }catch(StatusRuntimeException e){
            throw new IOException("Clip gRPC: "+e.getStatus().getCode().name());
        }
    }
}
