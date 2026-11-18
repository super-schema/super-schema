package com.acme.identity.accounts.accountchanged;

import java.util.Map;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.cloud.stream.function.StreamBridge;
import org.springframework.context.ApplicationContext;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageHeaders;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.stereotype.Component;

import com.acme.identity.accounts.accountchanged.*;

/**
 * 
 */
@Component("DefaultDefaultServiceEventsProducer")
@jakarta.annotation.Generated(value = "io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin",
		date = "2023-11-14T22:13:20.000Z")
public class DefaultDefaultServiceEventsProducer implements DefaultServiceEventsProducer {

	protected Logger log = LoggerFactory.getLogger(getClass());

	protected final StreamBridge streamBridge;

	protected final ApplicationContext applicationContext;

	public String onAccountChangedBindingName = "on-account-changed-out-0";

	public DefaultDefaultServiceEventsProducer(StreamBridge streamBridge, ApplicationContext applicationContext) {
		this.streamBridge = streamBridge;
		this.applicationContext = applicationContext;
	}

	/**
	 * 
	 */
	public boolean onAccountChanged(AccountChanged payload, AccountChangedHeaders headers) {
		log.debug("Sending message to topic: {}", onAccountChangedBindingName);
		Message message = MessageBuilder.createMessage(wrapNullPayload(payload), new MessageHeaders(headers));
		return streamBridge.send(onAccountChangedBindingName, message);
	}

	protected Object wrapNullPayload(Object payload) {
		if (payload != null) {
			return payload;
		}
		try {
			return Class.forName("org.springframework.kafka.support.KafkaNull").getField("INSTANCE").get(null);
		}
		catch (ClassNotFoundException | NoSuchFieldException | IllegalAccessException e) {
			log.warn("Unable to find KafkaNull class, returning null");
			return null;
		}
	}

}
