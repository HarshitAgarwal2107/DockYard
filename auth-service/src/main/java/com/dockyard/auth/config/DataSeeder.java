package com.dockyard.auth.config;

import com.dockyard.auth.model.Role;
import com.dockyard.auth.model.User;
import com.dockyard.auth.repo.UserRepository;
import org.mindrot.jbcrypt.BCrypt;
import org.springframework.boot.CommandLineRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class DataSeeder {

    // Demo accounts. Replace with real user management later.
    @Bean
    CommandLineRunner seedUsers(UserRepository repo) {
        return args -> {
            if (!repo.existsByUsername("owner")) {
                repo.save(new User("owner", BCrypt.hashpw("owner123", BCrypt.gensalt()), Role.OWNER));
            }
            if (!repo.existsByUsername("security")) {
                repo.save(new User("security", BCrypt.hashpw("security123", BCrypt.gensalt()), Role.SECURITY));
            }
        };
    }
}
